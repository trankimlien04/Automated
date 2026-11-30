/**
 * MOOD & CONTEXT RECOMMENDATION ENGINE (PHASE 5)
 * 
 * Quản lý và tính toán điểm phù hợp theo Tâm trạng, Nhu cầu và Thời lượng đọc sách.
 * 
 * 8 Nhóm Nhu cầu đọc cốt lõi:
 * 1. MOTIVATION_SELF_HELP: Tìm động lực và phát triển bản thân
 * 2. RELAXATION_ENTERTAINMENT: Thư giãn và giải trí
 * 3. STUDY_RESEARCH: Học tập và nghiên cứu
 * 4. CREATIVITY_INSPIRATION: Khơi nguồn sáng tạo
 * 5. BUSINESS_STARTUP: Kinh doanh và khởi nghiệp
 * 6. CAREER_SKILLS: Phát triển kỹ năng nghề nghiệp
 * 7. LOGIC_PROBLEM_SOLVING: Tư duy logic và giải quyết vấn đề
 * 8. LITERATURE_WORLD: Văn học và khám phá thế giới
 * 
 * Thời lượng đọc (Duration):
 * - quick: Sách đọc nhanh (<= 200 trang)
 * - medium: Sách độ dài vừa phải (201 - 400 trang)
 * - deep: Sách chuyên sâu (> 400 trang)
 * 
 * Đa dạng hóa (Diversity / MMR):
 * - Giảm hiện tượng tập trung quá mức vào 1 thể loại duy nhất, bổ sung các chủ đề liên quan.
 */

const nlpService = require('./nlpService');

// 8 Nhóm Nhu cầu đọc (Mood & Context Taxonomy)
const READING_MOODS = {
    MOTIVATION_SELF_HELP: {
        id: 'MOTIVATION_SELF_HELP',
        label: 'Tìm động lực & Phát triển bản thân',
        icon: 'Flame',
        keywords: [
            'động lực', 'phát triển bản thân', 'nghị lực', 'thành công', 'thói quen', 
            'kỷ luật', 'tự tin', 'vượt khó', 'tích cực', 'nội lực', 'ý chí', 'hành động',
            'mục tiêu', 'tự hoàn thiện', 'thay đổi', 'bứt phá', 'kiên trì', 'hạnh phúc'
        ],
        preferredCategories: ['Kỹ năng & Phát triển', 'Tâm lý học', 'Kỹ năng sống', 'Đạo đức']
    },
    RELAXATION_ENTERTAINMENT: {
        id: 'RELAXATION_ENTERTAINMENT',
        label: 'Thư giãn & Giải trí nhẹ nhàng',
        icon: 'Coffee',
        keywords: [
            'thư giãn', 'giải trí', 'nhẹ nhàng', 'hài hước', 'tản văn', 'truyện ngắn', 
            'bình yên', 'chữa lành', 'yêu đời', 'vui vẻ', 'hồn nhiên', 'thơ ca', 'ấm áp',
            'an yên', 'tĩnh tâm', 'thanh thản', 'nghỉ ngơi', 'nụ cười'
        ],
        preferredCategories: ['Văn học', 'Tiểu thuyết', 'Thơ ca', 'Truyện ngắn', 'Tản văn']
    },
    STUDY_RESEARCH: {
        id: 'STUDY_RESEARCH',
        label: 'Học tập & Nghiên cứu học thuật',
        icon: 'GraduationCap',
        keywords: [
            'nghiên cứu', 'học tập', 'giáo trình', 'học thuật', 'phân tích', 'khoa học', 
            'kiến thức', 'chuyên khảo', 'lý thuyết', 'phương pháp', 'toán học', 'vật lý',
            'hóa học', 'sinh học', 'tài liệu', 'học phần', 'khảo cứu'
        ],
        preferredCategories: ['Khoa học & Công nghệ', 'Giáo trình', 'Lịch sử', 'Y học & Sức khỏe']
    },
    CREATIVITY_INSPIRATION: {
        id: 'CREATIVITY_INSPIRATION',
        label: 'Khơi nguồn sáng tạo & Ý tưởng',
        icon: 'Sparkles',
        keywords: [
            'sáng tạo', 'ý tưởng', 'cảm hứng', 'đột phá', 'nghệ thuật', 'thiết kế', 
            'đổi mới', 'tư duy khác biệt', 'mới lạ', 'trí tưởng tượng', 'mindmap', 'hội họa',
            'kiến trúc', 'phá cách', 'táo bạo', 'ngẫu hứng'
        ],
        preferredCategories: ['Nghệ thuật & Hội họa', 'Thiết kế', 'Kỹ năng & Phát triển']
    },
    BUSINESS_STARTUP: {
        id: 'BUSINESS_STARTUP',
        label: 'Kinh doanh & Khởi nghiệp',
        icon: 'TrendingUp',
        keywords: [
            'kinh doanh', 'khởi nghiệp', 'doanh nghiệp', 'đầu tư', 'tài chính', 'thị trường', 
            'marketing', 'chiến lược', 'lãnh đạo', 'lợi nhuận', 'bán hàng', 'quản trị',
            'khách hàng', 'startup', 'doanh nhân', 'tài sản', 'chứng khoán', 'tiền tệ'
        ],
        preferredCategories: ['Kinh tế & Quản trị', 'Tài chính - Kế toán', 'Marketing', 'Khởi nghiệp']
    },
    CAREER_SKILLS: {
        id: 'CAREER_SKILLS',
        label: 'Phát triển kỹ năng nghề nghiệp',
        icon: 'Briefcase',
        keywords: [
            'nghề nghiệp', 'công sở', 'lập trình', 'chuyên môn', 'kỹ năng mềm', 'giao tiếp', 
            'thuyết trình', 'đàm phán', 'quản lý dự án', 'làm việc nhóm', 'công nghệ thông tin',
            'node.js', 'react', 'python', 'quản lý thời gian', 'chuyên nghiệp', 'tin học'
        ],
        preferredCategories: ['Khoa học & Công nghệ', 'Kỹ năng & Phát triển', 'Tin học & Phần mềm']
    },
    LOGIC_PROBLEM_SOLVING: {
        id: 'LOGIC_PROBLEM_SOLVING',
        label: 'Tư duy logic & Giải quyết vấn đề',
        icon: 'Cpu',
        keywords: [
            'tư duy logic', 'phản biện', 'giải quyết vấn đề', 'thuật toán', 'suy luận', 
            'ra quyết định', 'cấu trúc', 'triết học', 'nhận thức', 'tư duy phản biện',
            'logic học', 'mô hình', 'nguyên lý', 'nghịch lý', 'não bộ', 'tư duy nhanh và chậm'
        ],
        preferredCategories: ['Triết học', 'Khoa học máy tính', 'Toán học & Logic', 'Tâm lý học']
    },
    LITERATURE_WORLD: {
        id: 'LITERATURE_WORLD',
        label: 'Văn học & Khám phá thế giới',
        icon: 'Globe',
        keywords: [
            'văn học', 'tiểu thuyết', 'kinh điển', 'thế giới', 'văn hóa', 'lịch sử', 
            'nhân loại', 'khám phá', 'du ký', 'địa lý', 'quốc gia', 'tác phẩm',
            'truyền thuyết', 'dân tộc', 'văn minh', 'xã hội', 'con người'
        ],
        preferredCategories: ['Văn học', 'Tiểu thuyết kinh điển', 'Lịch sử thế giới', 'Địa lý & Du lịch']
    }
};

class MoodContextEngine {
    constructor() {
        this.moodTaxonomy = READING_MOODS;
    }

    /**
     * Lấy danh sách các nhóm nhu cầu đọc hỗ trợ
     */
    getAvailableMoods() {
        return Object.values(this.moodTaxonomy).map(m => ({
            id: m.id,
            label: m.label,
            icon: m.icon,
            keywordsCount: m.keywords.length
        }));
    }

    /**
     * Tính điểm độ phù hợp theo một nhóm tâm trạng cụ thể
     * @param {Object} book Metadata của sách (title, description, category_name, author_name)
     * @param {string} moodId ID nhóm nhu cầu (vd: MOTIVATION_SELF_HELP)
     * @returns {{ score: number, matchedTerms: string[], isCategoryMatched: boolean }}
     */
    scoreSingleMood(book, moodId) {
        const moodConfig = this.moodTaxonomy[moodId];
        if (!moodConfig) {
            return { score: 0, matchedTerms: [], isCategoryMatched: false };
        }

        const titleText = (book.title || '').toLowerCase();
        const descText = (book.description || '').toLowerCase();
        const catText = (book.category_name || '').toLowerCase();
        const fullContent = `${titleText} ${descText} ${catText}`;
        const fullContentNoDiacritics = nlpService.removeVietnameseDiacritics(fullContent);

        let termMatchScore = 0;
        const matchedTerms = [];

        // 1. Kiểm tra từ khóa đặc trưng của tâm trạng
        for (const kw of moodConfig.keywords) {
            const kwLower = kw.toLowerCase();
            const kwNoDiacritics = nlpService.removeVietnameseDiacritics(kwLower);

            let hit = false;
            // Khớp trong tiêu đề (trọng số cao)
            if (titleText.includes(kwLower) || fullContentNoDiacritics.includes(kwNoDiacritics)) {
                if (titleText.includes(kwLower)) {
                    termMatchScore += 0.40;
                    hit = true;
                } else if (descText.includes(kwLower)) {
                    termMatchScore += 0.20;
                    hit = true;
                }
            }

            if (hit && !matchedTerms.includes(kw)) {
                matchedTerms.push(kw);
            }
        }

        // 2. Kiểm tra thể loại ưu tiên
        let categoryBonus = 0;
        let isCategoryMatched = false;
        if (book.category_name) {
            const catNameLower = book.category_name.toLowerCase();
            for (const prefCat of moodConfig.preferredCategories) {
                if (catNameLower.includes(prefCat.toLowerCase()) || prefCat.toLowerCase().includes(catNameLower)) {
                    categoryBonus = 0.35;
                    isCategoryMatched = true;
                    break;
                }
            }
        }

        const rawScore = Math.min(1.0, termMatchScore + categoryBonus);
        return {
            score: parseFloat(rawScore.toFixed(4)),
            matchedTerms,
            isCategoryMatched
        };
    }

    /**
     * Tính điểm phù hợp theo thời lượng đọc (Duration Score)
     * @param {Object} book Metadata sách
     * @param {string} durationOption 'quick' | 'medium' | 'deep' | 'all'
     * @returns {{ score: number, pageCount: number|null, durationLabel: string, hasRealPageData: boolean }}
     */
    scoreDuration(book, durationOption = 'all') {
        const option = (durationOption || 'all').toLowerCase();
        if (option === 'all' || option === 'any') {
            return {
                score: 1.0,
                pageCount: book.page_count !== undefined && book.page_count !== null ? Number(book.page_count) : null,
                durationLabel: 'Bất kỳ độ dài',
                hasRealPageData: Boolean(book.page_count && Number(book.page_count) > 0)
            };
        }

        const pageCount = book.page_count !== undefined && book.page_count !== null ? Number(book.page_count) : null;
        
        // Cơ chế tôn trọng dữ liệu thực tế: Nếu sách chưa có trường page_count chính xác trong CSDL
        // Giữ điểm trung tính 0.80 để không loại trừ sách vô căn cứ ("Không tự tạo số trang").
        if (!pageCount || isNaN(pageCount) || pageCount <= 0) {
            return {
                score: 0.80,
                pageCount: null,
                durationLabel: 'Chưa cập nhật số trang (Trung tính)',
                hasRealPageData: false
            };
        }

        let score = 0.30;
        let label = '';

        if (option === 'quick') {
            label = 'Đọc nhanh (<= 200 trang)';
            if (pageCount <= 200) score = 1.0;
            else if (pageCount <= 300) score = 0.55;
            else score = 0.20;
        } else if (option === 'medium') {
            label = 'Vừa phải (201 - 400 trang)';
            if (pageCount >= 201 && pageCount <= 400) score = 1.0;
            else if (pageCount >= 150 && pageCount <= 500) score = 0.60;
            else score = 0.30;
        } else if (option === 'deep') {
            label = 'Chuyên sâu (> 400 trang)';
            if (pageCount > 400) score = 1.0;
            else if (pageCount >= 300) score = 0.60;
            else score = 0.20;
        }

        return {
            score: parseFloat(score.toFixed(4)),
            pageCount,
            durationLabel: label,
            hasRealPageData: true
        };
    }

    /**
     * Tính điểm tổng hợp Ngữ cảnh (ContextScore = MoodScore x DurationScore)
     * @param {Object} book Metadata của sách
     * @param {Object} contextOptions { moods: string[], duration: string }
     * @returns {{ contextScore: number, moodScore: number, durationScore: number, matchedMoods: string[], matchedTerms: string[], contextDetails: Object }}
     */
    computeContextScore(book, { moods = [], duration = 'all' } = {}) {
        const moodList = Array.isArray(moods) 
            ? moods 
            : (typeof moods === 'string' && moods.trim().length > 0 ? moods.split(',').map(s => s.trim()) : []);

        const hasMoods = moodList.length > 0;
        const hasDuration = duration && duration !== 'all' && duration !== 'any';

        if (!hasMoods && !hasDuration) {
            return {
                contextScore: 0,
                moodScore: 0,
                durationScore: 1.0,
                matchedMoods: [],
                matchedTerms: [],
                contextDetails: { reason: 'Không kích hoạt ngữ cảnh' }
            };
        }

        // 1. Tính MoodScore
        let maxMoodScore = 0;
        const matchedMoods = [];
        let allMatchedTerms = [];
        let matchCount = 0;

        for (const mId of moodList) {
            const moodRes = this.scoreSingleMood(book, mId);
            if (moodRes.score > 0.15) {
                matchCount++;
                const moodCfg = this.moodTaxonomy[mId];
                if (moodCfg && !matchedMoods.includes(moodCfg.label)) {
                    matchedMoods.push(moodCfg.label);
                }
                allMatchedTerms.push(...moodRes.matchedTerms);
            }
            if (moodRes.score > maxMoodScore) {
                maxMoodScore = moodRes.score;
            }
        }

        // Bonus khi sách khớp nhiều nhu cầu đọc mà độc giả đã chọn đồng thời
        if (matchCount > 1) {
            maxMoodScore = Math.min(1.0, maxMoodScore + (matchCount - 1) * 0.10);
        }

        const moodScore = hasMoods ? maxMoodScore : 0.0;

        // 2. Tính DurationScore
        const durationRes = this.scoreDuration(book, duration);
        const durationScore = durationRes.score;

        // 3. Kết hợp ContextScore
        let finalContextScore = 0;
        if (hasMoods && hasDuration) {
            finalContextScore = (0.75 * moodScore) + (0.25 * durationScore);
        } else if (hasMoods) {
            finalContextScore = moodScore;
        } else {
            finalContextScore = durationScore;
        }

        return {
            contextScore: parseFloat(finalContextScore.toFixed(4)),
            moodScore: parseFloat(moodScore.toFixed(4)),
            durationScore: parseFloat(durationScore.toFixed(4)),
            matchedMoods,
            matchedTerms: Array.from(new Set(allMatchedTerms)),
            contextDetails: {
                hasRealPageData: durationRes.hasRealPageData,
                pageCount: durationRes.pageCount,
                durationLabel: durationRes.durationLabel,
                primaryMatchedMood: matchedMoods[0] || null
            }
        };
    }

    /**
     * Thuật toán Đa dạng hóa danh sách đề xuất (Maximal Marginal Relevance / Topic Diversification)
     * Tránh tình trạng gợi ý trùng lặp quá nhiều sách thuộc cùng 1 thể loại.
     * @param {Array} scoredBooks Danh sách sách đã được tính FinalScore
     * @param {number} limit Số lượng đầu sách cần lấy ra
     * @param {number} maxPerCategory Giới hạn số sách tối đa trên mỗi thể loại trước khi bị phạt điểm đa dạng
     * @returns {Array} Danh sách đã được tái sắp xếp cân bằng giữa độ phù hợp và độ đa dạng
     */
    applyDiversityReranking(scoredBooks, limit = 12, maxPerCategory = 3) {
        if (!Array.isArray(scoredBooks) || scoredBooks.length <= limit) {
            return scoredBooks;
        }

        const selected = [];
        const pool = [...scoredBooks];
        const categoryCounts = new Map();

        while (selected.length < limit && pool.length > 0) {
            let bestIndex = 0;
            let bestAdjustedScore = -1;

            for (let i = 0; i < pool.length; i++) {
                const candidate = pool[i];
                const catId = candidate.category_id || 0;
                const currentCatCount = categoryCounts.get(catId) || 0;

                // Phạt điểm nhẹ nếu thể loại này đã xuất hiện >= maxPerCategory cuốn
                let penaltyFactor = 1.0;
                if (currentCatCount >= maxPerCategory) {
                    penaltyFactor = Math.max(0.5, 1.0 - (currentCatCount - maxPerCategory + 1) * 0.15);
                }

                const baseScore = candidate.hybrid_score !== undefined ? candidate.hybrid_score : (candidate.match_score / 100);
                const adjustedScore = baseScore * penaltyFactor;

                if (adjustedScore > bestAdjustedScore) {
                    bestAdjustedScore = adjustedScore;
                    bestIndex = i;
                }
            }

            const chosen = pool.splice(bestIndex, 1)[0];
            selected.push(chosen);

            const catId = chosen.category_id || 0;
            categoryCounts.set(catId, (categoryCounts.get(catId) || 0) + 1);
        }

        return selected;
    }

    /**
     * Phân tích Reading DNA (Hồ sơ gen đọc sách) từ dữ liệu mượn đọc thực tế
     * @param {Array} borrowRecords Danh sách bản ghi mượn thực tế của độc giả
     * @param {Array} categories Danh mục thể loại trong thư viện
     * @returns {Object} Hồ sơ DNA trực quan hóa
     */
    analyzeReadingDNA(borrowRecords = [], categories = []) {
        const totalBorrowed = borrowRecords.length;

        if (totalBorrowed < 2) {
            return {
                has_enough_data: false,
                total_borrowed: totalBorrowed,
                message: 'Chưa đủ dữ liệu DNA đọc sách. Hãy mượn từ 2 cuốn sách trở lên để hệ thống phân tích biểu đồ thói quen đọc của bạn.',
                dna_radar_points: [],
                dominant_theme: null,
                diversity_index: 0
            };
        }

        const categoryStats = new Map();

        borrowRecords.forEach(rec => {
            const catName = rec.category_name || 'Khác';
            const catId = rec.category_id || 0;
            const current = categoryStats.get(catName) || { name: catName, id: catId, count: 0 };
            current.count += 1;
            categoryStats.set(catName, current);
        });

        const sortedCategories = Array.from(categoryStats.values()).sort((a, b) => b.count - a.count);

        const radarPoints = sortedCategories.map(cat => ({
            category: cat.name,
            count: cat.count,
            percentage: parseFloat(((cat.count / totalBorrowed) * 100).toFixed(1)),
            affinity_score: Math.min(100, Math.round((cat.count / totalBorrowed) * 100 * 1.2))
        }));

        const distinctCategoriesCount = sortedCategories.length;
        const totalKnownCategories = Math.max(1, categories.length || 6);
        const diversityIndex = parseFloat((distinctCategoriesCount / totalKnownCategories).toFixed(2));

        let personaTitle = 'Độc giả chuyên tâm';
        if (distinctCategoriesCount >= 4) {
            personaTitle = 'Độc giả Đa lĩnh vực (Bách khoa)';
        } else if (distinctCategoriesCount >= 2) {
            personaTitle = `Độc giả Yêu thích ${sortedCategories[0].name}`;
        }

        return {
            has_enough_data: true,
            total_borrowed: totalBorrowed,
            unique_categories_read: distinctCategoriesCount,
            diversity_index: diversityIndex,
            dominant_theme: sortedCategories[0].name,
            reading_persona: personaTitle,
            dna_radar_points: radarPoints,
            summary: `Đã đọc ${totalBorrowed} lượt mượn qua ${distinctCategoriesCount} chủ đề khác nhau, nổi bật nhất là ${sortedCategories[0].name} (${radarPoints[0].percentage}%).`
        };
    }
}

const moodContextEngine = new MoodContextEngine();
module.exports = moodContextEngine;

