/**
 * HYBRID RECOMMENDATION ENGINE (PHASE 5: 4-WAY ADAPTIVE HYBRID RECOMMENDATION)
 * 
 * Kết hợp đa chiều và thông minh giữa 4 nguồn tín hiệu cốt lõi:
 * 1. ContentScore: Điểm tương đồng nội dung sách (TF-IDF & Cosine Similarity)
 * 2. CollaborativeScore: Điểm tương quan hành vi mượn đọc cộng đồng (Item-Based CF)
 * 3. SemanticScore: Điểm tương đồng ngữ nghĩa câu truy vấn tự nhiên (Semantic Search Embeddings)
 * 4. ContextScore: Điểm phù hợp theo Tâm trạng (Moods) & Thời lượng đọc (Duration)
 * 
 * Công thức tổng hợp thích ứng 4 chiều (Adaptive 4-Way Scoring):
 * FinalScore = alpha_eff * ContentScore + beta_eff * CollaborativeScore + gamma_eff * SemanticScore + delta_eff * ContextScore
 * 
 * Luôn đảm bảo:
 * - Mọi điểm thành phần in [0, 1]
 * - alpha_eff + beta_eff + gamma_eff + delta_eff = 1.0 tuyệt đối.
 * - Khi không có ngữ cảnh (delta = 0), kế thừa hoàn toàn Phase 4.
 * - Khi không có truy vấn ngữ nghĩa (gamma = 0), kế thừa Phase 3 & tích hợp Context.
 * - Khi Cold Start hoặc thiếu dữ liệu CF, tự động tái phân bổ trọng số không làm sụt giảm điểm vô cớ.
 */

const tfidfEngine = require('./tfidfEngine');
const collaborativeEngine = require('./collaborativeEngine');
const semanticEngine = require('./semanticEngine');
const moodContextEngine = require('./moodContextEngine');

class HybridEngine {
    constructor() {
        this.defaultConfig = {
            alpha: 0.60,  // Content-Based
            beta: 0.40,   // Collaborative
            gamma: 0.55,  // Semantic Search (khi chỉ có truy vấn tự nhiên)
            delta: 0.40   // Mood & Context (khi chỉ có ngữ cảnh)
        };
    }

    /**
     * Đảm bảo toàn bộ mô hình TF-IDF, CF và Semantic Search đều đã được nạp
     */
    async ensureInitialized(db) {
        const [tfidfModel, cfModel, semanticModel] = await Promise.all([
            tfidfEngine.ensureInitialized(db),
            collaborativeEngine.ensureInitialized(db),
            semanticEngine.ensureInitialized(db)
        ]);

        return { tfidfModel, cfModel, semanticModel, moodEngine: moodContextEngine };
    }

    /**
     * Xóa cache toàn bộ các mô hình TF-IDF, CF và Semantic
     * Gọi khi có sách mới hoặc tương tác mượn/đánh giá mới
     */
    invalidateAllCaches() {
        tfidfEngine.invalidateCache();
        collaborativeEngine.invalidateCache();
        semanticEngine.invalidateCache();
    }

    /**
     * Tính điểm tổng hợp thích ứng 4 chiều (Adaptive 4-Way Scoring)
     */
    combineScores({ 
        contentScore = 0, 
        collaborativeScore = 0, 
        semanticScore = 0, 
        contextScore = 0,
        coReadersCount = 0, 
        config = {} 
    }) {
        const alpha0 = config.alpha !== undefined ? config.alpha : this.defaultConfig.alpha;
        const beta0 = config.beta !== undefined ? config.beta : this.defaultConfig.beta;
        const gamma0 = config.gamma !== undefined ? config.gamma : this.defaultConfig.gamma;
        const delta0 = config.delta !== undefined ? config.delta : this.defaultConfig.delta;

        const hasSemantic = semanticScore !== undefined && semanticScore !== null && semanticScore > 0.05;
        const hasContext = contextScore !== undefined && contextScore !== null && contextScore > 0.08;
        const hasContent = contentScore > 0.02;
        const hasCF = collaborativeScore > 0.05;

        let effectiveAlpha = 0;
        let effectiveBeta = 0;
        let effectiveGamma = 0;
        let effectiveDelta = 0;
        let primarySource = 'content_based';

        // ====================================================================
        // TRƯỜNG HỢP 1: CẢ SEMANTIC SEARCH VÀ MOOD & CONTEXT ĐỀU KÍCH HOẠT
        // ====================================================================
        if (hasSemantic && hasContext) {
            effectiveGamma = gamma0; // ~0.35
            effectiveDelta = delta0; // ~0.35
            const remaining = Math.max(0, 1.0 - (effectiveGamma + effectiveDelta)); // ~0.30

            if (hasContent && hasCF) {
                const cfConfidence = Math.min(1.0, (coReadersCount || 1) / 3.0);
                effectiveBeta = remaining * 0.5 * (0.6 + 0.4 * cfConfidence); // ~0.12 - 0.15
                effectiveAlpha = remaining - effectiveBeta; // ~0.15 - 0.18
                primarySource = 'semantic_context_hybrid';
            } else if (hasContent && !hasCF) {
                effectiveBeta = 0.0;
                effectiveAlpha = remaining;
                primarySource = 'semantic_context_content';
            } else if (!hasContent && hasCF) {
                effectiveAlpha = 0.0;
                effectiveBeta = remaining;
                primarySource = 'semantic_context_cf';
            } else {
                // Cold Start với cả truy vấn và ngữ cảnh
                effectiveAlpha = 0.0;
                effectiveBeta = 0.0;
                effectiveGamma = 0.50;
                effectiveDelta = 0.50;
                primarySource = 'semantic_context_direct';
            }
        }
        // ====================================================================
        // TRƯỜNG HỢP 2: CHỈ CÓ MOOD & CONTEXT (KHÔNG CÓ TRUY VẤN TỰ NHIÊN)
        // ====================================================================
        else if (hasContext && !hasSemantic) {
            effectiveGamma = 0.0;
            effectiveDelta = 0.40;
            const remaining = 1.0 - effectiveDelta; // 0.60

            if (hasContent && hasCF) {
                const cfConfidence = Math.min(1.0, (coReadersCount || 1) / 3.0);
                effectiveBeta = remaining * 0.45 * (0.6 + 0.4 * cfConfidence); // ~0.20 - 0.27
                effectiveAlpha = remaining - effectiveBeta; // ~0.33 - 0.40
                primarySource = 'context_hybrid';
            } else if (hasContent && !hasCF) {
                effectiveBeta = 0.0;
                effectiveAlpha = 0.45;
                effectiveDelta = 0.55;
                primarySource = 'context_content';
            } else if (!hasContent && hasCF) {
                effectiveAlpha = 0.0;
                effectiveBeta = 0.35;
                effectiveDelta = 0.65;
                primarySource = 'context_cf';
            } else {
                // Cold Start với ngữ cảnh
                effectiveAlpha = 0.0;
                effectiveBeta = 0.0;
                effectiveDelta = 1.0;
                primarySource = 'context_direct';
            }
        }
        // ====================================================================
        // TRƯỜNG HỢP 3: CHỈ CÓ SEMANTIC SEARCH (KHÔNG CHỌN MOOD/CONTEXT)
        // ====================================================================
        else if (!hasContext && hasSemantic) {
            effectiveDelta = 0.0;
            if (hasContent && hasCF) {
                const cfConfidence = Math.min(1.0, (coReadersCount || 1) / 3.0);
                effectiveBeta = beta0 * 0.5 * (0.6 + 0.4 * cfConfidence);
                effectiveGamma = gamma0; // 0.55
                effectiveAlpha = 1.0 - (effectiveBeta + effectiveGamma);
                primarySource = 'semantic_hybrid';
            } else if (hasContent && !hasCF) {
                effectiveBeta = 0.0;
                effectiveGamma = 0.65;
                effectiveAlpha = 0.35;
                primarySource = 'semantic_content';
            } else if (!hasContent && hasCF) {
                effectiveAlpha = 0.0;
                effectiveGamma = 0.75;
                effectiveBeta = 0.25;
                primarySource = 'semantic_collaborative';
            } else {
                effectiveAlpha = 0.0;
                effectiveBeta = 0.0;
                effectiveGamma = 1.0;
                primarySource = 'semantic_direct';
            }
        }
        // ====================================================================
        // TRƯỜNG HỢP 4: GỢI Ý LAI TIÊU CHUẨN (KHÔNG TRUY VẤN, KHÔNG NGỮ CẢNH)
        // ====================================================================
        else {
            effectiveGamma = 0.0;
            effectiveDelta = 0.0;

            if (hasContent && hasCF) {
                const cfConfidence = Math.min(1.0, (coReadersCount || 1) / 3.0);
                effectiveBeta = 0.40 * (0.6 + 0.4 * cfConfidence);
                effectiveAlpha = 1.0 - effectiveBeta;
                primarySource = 'hybrid';
            } else if (hasContent && !hasCF) {
                effectiveAlpha = 1.0;
                effectiveBeta = 0.0;
                primarySource = 'content_based';
            } else if (!hasContent && hasCF) {
                effectiveAlpha = 0.0;
                effectiveBeta = 1.0;
                primarySource = 'collaborative';
            } else {
                effectiveAlpha = 0.5;
                effectiveBeta = 0.5;
                primarySource = 'none';
            }
        }

        // Tính điểm tổng hợp và chuẩn hóa trọng số chính xác tổng = 1.0
        const totalWeight = effectiveAlpha + effectiveBeta + effectiveGamma + effectiveDelta;
        if (totalWeight > 0 && Math.abs(totalWeight - 1.0) > 0.001) {
            effectiveAlpha = effectiveAlpha / totalWeight;
            effectiveBeta = effectiveBeta / totalWeight;
            effectiveGamma = effectiveGamma / totalWeight;
            effectiveDelta = effectiveDelta / totalWeight;
        }

        const rawScore = (effectiveAlpha * contentScore) 
            + (effectiveBeta * collaborativeScore) 
            + (effectiveGamma * semanticScore) 
            + (effectiveDelta * contextScore);

        return {
            hybridScore: Math.min(1.0, Math.max(0.0, parseFloat(rawScore.toFixed(4)))),
            effectiveAlpha: parseFloat(effectiveAlpha.toFixed(3)),
            effectiveBeta: parseFloat(effectiveBeta.toFixed(3)),
            effectiveGamma: parseFloat(effectiveGamma.toFixed(3)),
            effectiveDelta: parseFloat(effectiveDelta.toFixed(3)),
            primarySource
        };
    }

    /**
     * Sinh lý do gợi ý minh bạch (Explainable AI - XAI)
     */
    generateExplanations({ 
        book, 
        contentScore = 0, 
        semanticScore = 0, 
        semanticData = null, 
        contextScore = 0,
        contextData = null,
        commonTerms = [], 
        cfData = null, 
        anchorBookTitle = null, 
        isFavCategory = false, 
        isFavAuthor = false, 
        ratingNum = 0 
    }) {
        const reasons = [];
        let primaryReason = '';
        let badge = 'Phù hợp với bạn';

        const hasContext = contextScore > 0.15 && contextData;
        const hasSemantic = semanticScore > 0.08;
        const hasCF = cfData && cfData.collaborative_score > 0.05;
        const hasContent = contentScore > 0.08;

        // 1. Ưu tiên giải thích Context nếu có chọn tâm trạng / thời lượng
        if (hasContext && contextData.matchedMoods && contextData.matchedMoods.length > 0) {
            badge = contextScore >= 0.60 ? 'Đúng tâm trạng đọc' : 'Khớp ngữ cảnh AI';
            primaryReason = `Phù hợp với nhu cầu: ${contextData.matchedMoods.join(', ')}`;
            reasons.push(`Nội dung cuốn sách đáp ứng mục tiêu: "${contextData.matchedMoods[0]}"`);

            if (contextData.contextDetails && contextData.contextDetails.durationLabel) {
                reasons.push(`Thời lượng đọc: ${contextData.contextDetails.durationLabel}`);
            }

            if (contextData.matchedTerms && contextData.matchedTerms.length > 0) {
                const termStr = contextData.matchedTerms.slice(0, 3).map(t => `"${t}"`).join(', ');
                reasons.push(`Chứa các đặc trưng ngữ cảnh: ${termStr}`);
            }
        }

        // 2. Tiếp tục bổ sung Semantic nếu có
        if (hasSemantic) {
            const conceptName = semanticData && semanticData.matched_concept 
                ? semanticData.matched_concept 
                : 'Đúng nhu cầu tìm kiếm của bạn';
            
            if (!primaryReason) {
                badge = semanticScore >= 0.45 ? 'Khớp nhu cầu tìm kiếm' : 'Gợi ý ngữ nghĩa AI';
                primaryReason = `Khớp ${(semanticScore * 100).toFixed(0)}% với nhu cầu đọc (${conceptName})`;
            }
            reasons.push(`Khớp ngữ nghĩa câu truy vấn: "${conceptName}"`);

            if (semanticData && semanticData.common_features && semanticData.common_features.length > 0) {
                const featureNames = semanticData.common_features.map(f => `"${f.name}"`).slice(0, 2).join(', ');
                reasons.push(`Trùng khớp từ vựng: ${featureNames}`);
            }
        }

        // 3. Bổ sung Collaborative Filtering
        if (hasCF) {
            if (anchorBookTitle) {
                if (!primaryReason) {
                    badge = 'Gợi ý từ cộng đồng';
                    primaryReason = `Bạn đọc từng mượn "${anchorBookTitle}" đánh giá cao cuốn này`;
                }
                reasons.push(`Độc giả từng mượn "${anchorBookTitle}" cũng mượn cuốn này (${cfData.co_readers_count} bạn đọc cùng mượn)`);
            } else {
                if (!primaryReason) {
                    badge = 'Khuyên đọc hàng đầu';
                    primaryReason = 'Được nhiều bạn đọc có lịch sử mượn tương tự quan tâm';
                }
                reasons.push('Tương quan hành vi mượn đọc cao từ cộng đồng thư viện');
            }
        }

        // 4. Bổ sung Content-Based
        if (hasContent) {
            if (!primaryReason) {
                badge = contentScore >= 0.35 ? 'Độ khớp cao' : 'Cùng chủ đề';
                primaryReason = commonTerms.length > 0 
                    ? `Tương đồng ${(contentScore * 100).toFixed(0)}% nội dung (chủ đề: ${commonTerms[0]})`
                    : `Phù hợp với chủ đề thể loại ${book.category_name}`;
            }
            if (commonTerms && commonTerms.length > 0) {
                reasons.push(`Nội dung trùng khớp các chủ đề: ${commonTerms.slice(0, 2).join(', ')}`);
            }
        }

        if (!primaryReason) {
            primaryReason = `Sách nổi bật thể loại ${book.category_name || 'thư viện'}`;
            reasons.push(`Khám phá thêm đầu sách trong tủ sách ${book.category_name || 'thư viện'}`);
        }

        // Tín hiệu bổ sung
        if (isFavCategory) {
            reasons.push(`Thuộc thể loại bạn đã lưu: ${book.category_name}`);
        }
        if (isFavAuthor) {
            reasons.push(`Tác phẩm của tác giả bạn theo dõi: ${book.author_name}`);
        }
        if (ratingNum >= 4.5) {
            reasons.push(`Đánh giá xuất sắc ${ratingNum.toFixed(1)}★ từ độc giả thư viện`);
        }
        if (book.available_copies > 0) {
            reasons.push(`Còn ${book.available_copies}/${book.total_copies} bản sao sẵn sàng mượn`);
        } else {
            reasons.push('Tạm hết sách tại kệ (có thể đăng ký Đặt trước để xếp hàng)');
        }

        return {
            primaryReason,
            badge,
            matchReasons: reasons.slice(0, 4)
        };
    }

    /**
     * Đánh giá chất lượng danh sách đề xuất (Offline Evaluation Metrics)
     */
    evaluateRecommendations(recommendedBookIds, relevantBookIds, totalCatalogSize = 529, bookVectors = null) {
        if (!Array.isArray(recommendedBookIds) || recommendedBookIds.length === 0) {
            return {
                k: 0,
                precision: 0,
                recall: 0,
                coverage: 0,
                diversity: 0
            };
        }

        const K = recommendedBookIds.length;
        let hits = 0;

        for (const bId of recommendedBookIds) {
            if (relevantBookIds && relevantBookIds.has(bId)) {
                hits++;
            }
        }

        const precision = hits / K;
        const recall = relevantBookIds && relevantBookIds.size > 0 
            ? hits / relevantBookIds.size 
            : 0;

        const uniqueRecs = new Set(recommendedBookIds);
        const coverage = totalCatalogSize > 0 ? uniqueRecs.size / totalCatalogSize : 0;

        let totalDistance = 0;
        let pairCount = 0;

        if (bookVectors && recommendedBookIds.length > 1) {
            for (let i = 0; i < recommendedBookIds.length; i++) {
                const vecA = bookVectors.get(recommendedBookIds[i]);
                if (!vecA) continue;
                for (let j = i + 1; j < recommendedBookIds.length; j++) {
                    const vecB = bookVectors.get(recommendedBookIds[j]);
                    if (!vecB) continue;

                    const { similarity } = tfidfEngine.computeCosineSimilarity(vecA, vecB);
                    totalDistance += (1.0 - similarity);
                    pairCount++;
                }
            }
        }

        const diversity = pairCount > 0 ? totalDistance / pairCount : 0.5;

        return {
            k: K,
            precision: parseFloat(precision.toFixed(4)),
            recall: parseFloat(recall.toFixed(4)),
            coverage: parseFloat(coverage.toFixed(4)),
            diversity: parseFloat(diversity.toFixed(4)),
            hits,
            groundTruthSize: relevantBookIds ? relevantBookIds.size : 0
        };
    }
}

const hybridEngine = new HybridEngine();
module.exports = hybridEngine;
