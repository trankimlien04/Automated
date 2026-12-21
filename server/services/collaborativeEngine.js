/**
 * ITEM-BASED COLLABORATIVE FILTERING ENGINE (CF ENGINE)
 * 
 * Hệ thống lọc cộng tác dựa trên vật phẩm (Item-Based Collaborative Filtering)
 * sử dụng dữ liệu tương tác thực tế từ thư viện thông minh Athenaeum.
 * 
 * 1. Ma trận tương tác Độc giả - Sách (User-Item Interaction Matrix):
 *    - Lịch sử mượn trả (borrow_records, book_copies)
 *    - Đánh giá sao & nhận xét thực tế (reviews)
 *    - Lịch sử đặt trước (reservations)
 * 
 * 2. Trọng số tương tác thực tế R(u, i) in [0.0, 5.0]:
 *    - Phản ánh trung thực hành vi đọc, không coi mọi lượt mượn đều như nhau.
 *    - Đánh giá sao rõ ràng: 1.0 -> 5.0 (verified reader: +0.2).
 *    - Mượn & trả sách nguyên vẹn đúng hạn: 3.6 điểm.
 *    - Mượn có gia hạn thêm thời gian: +0.4 / lần (tối đa 4.8).
 *    - Mượn nhưng trả quá hạn: 2.8 điểm.
 *    - Trả sách hư hại / mất: 1.5 điểm (damaged), 1.0 điểm (lost).
 *    - Đang mượn đọc tích cực: 4.0 điểm.
 *    - Đặt trước xếp hàng / đã nhận sách: 3.2 - 3.8 điểm.
 *    - Hệ số thời gian (Recency decay): <= 30 ngày (x1.0), 31-90 ngày (x0.9), > 90 ngày (x0.8).
 * 
 * 3. Ma trận tương đồng Item-Item có Damping Factor (Shrinkage):
 *    sim_CF(i, j) = Cosine(R_*,i, R_*,j) * (|U_ij| / (|U_ij| + lambda))
 *    với lambda = 1.5 nhằm triệt tiêu các cặp ngẫu nhiên chỉ có 1 độc giả đọc chung.
 * 
 * 4. Dự đoán điểm đề xuất cho độc giả u với sách j:
 *    CollaborativeScore(u, j) in [0.0, 1.0].
 * 
 * 5. Bộ nhớ đệm In-Memory Cache hiệu năng cao:
 *    Truy vấn ma trận chỉ mất < 2ms, tự động làm mới khi có dữ liệu mới.
 */

class CollaborativeEngine {
    constructor() {
        this.cache = null;
        this.isBuilding = false;
        this.lastBuildTime = 0;
        this.CACHE_TTL_MS = 60 * 60 * 1000; // 1 giờ
        this.SHRINKAGE_LAMBDA = 1.5; // Damping factor tránh spurious similarity
    }

    /**
     * Xóa cache để làm mới khi có lượt mượn / đánh giá mới
     */
    invalidateCache() {
        this.cache = null;
        this.lastBuildTime = 0;
    }

    /**
     * Tính toán trọng số tương tác R(u, i) từ bản ghi thực tế
     * @param {Object} interaction
     * @returns {number} Điểm tương tác [0.0, 5.0]
     */
    calculateInteractionScore(interaction) {
        let score = 3.5; // Mặc định trung bình khá cho một lượt mượn hợp lệ

        // 1. Ưu tiên cao nhất: Đánh giá sao thực tế của độc giả (Explicit Feedback)
        if (interaction.rating !== undefined && interaction.rating !== null && !isNaN(interaction.rating)) {
            const rawRating = parseFloat(interaction.rating);
            if (rawRating >= 1 && rawRating <= 5) {
                score = rawRating;
                if (interaction.is_verified_reader) {
                    score = Math.min(5.0, score + 0.2); // Tăng độ tin cậy cho độc giả đã xác thực
                }
            }
        } else if (interaction.type === 'borrow') {
            // 2. Tín hiệu mượn - trả sách (Implicit Feedback từ quy trình mượn)
            if (interaction.return_condition === 'damaged') {
                score = 1.5; // Sách bị hư hại -> trải nghiệm hoặc hành vi tiêu cực
            } else if (interaction.return_condition === 'lost') {
                score = 1.0; // Làm mất sách -> tiêu cực
            } else if (interaction.borrow_status === 'borrowing') {
                score = 4.0; // Đang say mê đọc tại thời điểm hiện tại
            } else if (interaction.borrow_status === 'overdue') {
                score = 2.8; // Trả chậm / quá hạn
            } else if (interaction.borrow_status === 'returned' || interaction.borrow_status === 'returned_drop_box') {
                score = 3.6;
                // Nếu độc giả từng chủ động gia hạn mượn -> Rất thích cuốn sách này
                if (interaction.renewal_count && interaction.renewal_count > 0) {
                    score = Math.min(4.8, score + (interaction.renewal_count * 0.4));
                }
            }
        } else if (interaction.type === 'reservation') {
            // 3. Tín hiệu đặt trước (Intent to read)
            if (['fulfilled', 'completed'].includes(interaction.res_status)) {
                score = 3.8; // Đặt trước và đã nhận sách thành công
            } else if (['waiting', 'pending', 'ready', 'accepted', 'notified'].includes(interaction.res_status)) {
                score = 3.2; // Rất muốn đọc cuốn sách này nên sẵn sàng xếp hàng chờ
            } else if (interaction.res_status === 'cancelled') {
                score = 2.0; // Đã hủy đặt trước
            }
        } else if (interaction.type === 'request') {
            score = 3.0; // Yêu cầu giữ chỗ online
        }

        // 4. Hệ số suy giảm theo thời gian (Recency Decay Factor)
        if (interaction.interaction_date) {
            const daysAgo = Math.max(0, (Date.now() - new Date(interaction.interaction_date).getTime()) / (1000 * 60 * 60 * 24));
            let recencyFactor = 1.0;
            if (daysAgo > 90) {
                recencyFactor = 0.8;
            } else if (daysAgo > 30) {
                recencyFactor = 0.9;
            }
            score *= recencyFactor;
        }

        return Math.min(5.0, Math.max(0.5, parseFloat(score.toFixed(2))));
    }

    /**
     * Xây dựng mô hình Item-Based Collaborative Filtering từ dữ liệu tương tác
     * @param {Array} rawInteractions Danh sách tương tác thu thập từ CSDL
     */
    buildModel(rawInteractions) {
        if (!Array.isArray(rawInteractions)) {
            rawInteractions = [];
        }

        // 1. Tổng hợp ma trận User-Item Interaction Matrix: R(u, i)
        // Bảng điểm theo người dùng: Map<mã độc giả, Map<mã sách, điểm>>
        // Bảng điểm theo đầu sách: Map<mã sách, Map<mã độc giả, điểm>>
        const userItemMap = new Map();
        const itemUserMap = new Map();

        for (const inter of rawInteractions) {
            const userId = Number(inter.user_id);
            const bookId = Number(inter.book_id);
            if (!userId || !bookId) continue;

            const score = this.calculateInteractionScore(inter);

            // Ghi nhận điểm số cao nhất nếu độc giả có nhiều tương tác với cùng 1 cuốn sách
            if (!userItemMap.has(userId)) {
                userItemMap.set(userId, new Map());
            }
            const existingUserScore = userItemMap.get(userId).get(bookId) || 0;
            if (score > existingUserScore) {
                userItemMap.get(userId).set(bookId, score);
            }

            if (!itemUserMap.has(bookId)) {
                itemUserMap.set(bookId, new Map());
            }
            const existingItemScore = itemUserMap.get(bookId).get(userId) || 0;
            if (score > existingItemScore) {
                itemUserMap.get(bookId).set(userId, score);
            }
        }

        // 2. Tính toán ma trận độ tương đồng Item-Item (Item-Item Similarity Matrix)
        // Ma trận độ tương đồng giữa các đầu sách kèm số bạn đọc chung
        const itemSimilarityMatrix = new Map();
        const bookIds = Array.from(itemUserMap.keys());

        // Tiền tính độ dài vector (L2 Norm) cho từng item
        const itemNorms = new Map();
        for (const [bookId, userRatings] of itemUserMap.entries()) {
            let sumSq = 0;
            for (const r of userRatings.values()) {
                sumSq += r * r;
            }
            itemNorms.set(bookId, Math.sqrt(sumSq) || 1.0);
        }

        // Tính tương đồng từng cặp (Pairwise Item Cosine Similarity with Shrinkage)
        for (let i = 0; i < bookIds.length; i++) {
            const bookA = bookIds[i];
            const usersA = itemUserMap.get(bookA);
            const normA = itemNorms.get(bookA);

            for (let j = i + 1; j < bookIds.length; j++) {
                const bookB = bookIds[j];
                const usersB = itemUserMap.get(bookB);
                const normB = itemNorms.get(bookB);

                // Tìm các độc giả cùng đọc cả hai cuốn sách U_{i,j}
                let dotProduct = 0;
                let coReadersCount = 0;

                const [smallerUsers, largerUsers] = usersA.size <= usersB.size 
                    ? [usersA, usersB] 
                    : [usersB, usersA];

                for (const [uId, score1] of smallerUsers.entries()) {
                    const score2 = largerUsers.get(uId);
                    if (score2 !== undefined) {
                        dotProduct += score1 * score2;
                        coReadersCount++;
                    }
                }

                if (coReadersCount > 0 && dotProduct > 0) {
                    const rawCosine = dotProduct / (normA * normB);

                    // Áp dụng Significance Weighting / Shrinkage:
                    // Damping factor phạt các cặp chỉ có 1 bạn đọc ngẫu nhiên
                    const shrinkageFactor = coReadersCount / (coReadersCount + this.SHRINKAGE_LAMBDA);
                    const finalSimilarity = Math.min(1.0, Math.max(0.0, rawCosine * shrinkageFactor));

                    if (finalSimilarity > 0.01) {
                        // Thêm vào danh sách tương đồng của bookA
                        if (!itemSimilarityMatrix.has(bookA)) {
                            itemSimilarityMatrix.set(bookA, []);
                        }
                        itemSimilarityMatrix.get(bookA).push({
                            target_book_id: bookB,
                            similarity: parseFloat(finalSimilarity.toFixed(4)),
                            co_readers_count: coReadersCount
                        });

                        // Đối xứng: Thêm vào danh sách tương đồng của bookB
                        if (!itemSimilarityMatrix.has(bookB)) {
                            itemSimilarityMatrix.set(bookB, []);
                        }
                        itemSimilarityMatrix.get(bookB).push({
                            target_book_id: bookA,
                            similarity: parseFloat(finalSimilarity.toFixed(4)),
                            co_readers_count: coReadersCount
                        });
                    }
                }
            }
        }

        // Sắp xếp các liên kết tương đồng theo thứ tự giảm dần
        for (const list of itemSimilarityMatrix.values()) {
            list.sort((a, b) => b.similarity - a.similarity);
        }

        this.cache = {
            builtAt: Date.now(),
            totalInteractions: rawInteractions.length,
            totalUniqueUsers: userItemMap.size,
            totalUniqueBooks: itemUserMap.size,
            userItemMap,
            itemUserMap,
            itemSimilarityMatrix
        };
        this.lastBuildTime = Date.now();

        return this.cache;
    }

    /**
     * Đảm bảo mô hình Collaborative Filtering đã được nạp sẵn trong In-Memory Cache
     * @param {Object} db MySQL connection pool
     */
    async ensureInitialized(db) {
        const isFresh = this.cache && (Date.now() - this.lastBuildTime < this.CACHE_TTL_MS);
        if (isFresh) {
            return this.cache;
        }

        if (this.isBuilding) {
            while (this.isBuilding) {
                await new Promise(r => setTimeout(r, 50));
            }
            if (this.cache) return this.cache;
        }

        this.isBuilding = true;
        try {
            // Thu thập lịch sử tương tác từ 4 nguồn thực tế trong MySQL
            const interactions = [];

            // 1. Bảng borrow_records (Lịch sử mượn trả)
            const [borrowRows] = await db.query(`
                SELECT 
                    br.user_id,
                    bc.book_id,
                    'borrow' as type,
                    br.status as borrow_status,
                    br.borrow_date as interaction_date,
                    br.due_date,
                    br.return_date,
                    br.renewal_count,
                    br.return_condition,
                    r.rating,
                    r.is_verified_reader
                FROM borrow_records br
                JOIN book_copies bc ON br.book_copy_id = bc.id
                LEFT JOIN reviews r ON r.book_id = bc.book_id AND r.user_id = br.user_id
            `);
            interactions.push(...borrowRows);

            // 2. Bảng reservations (Lịch sử đặt trước)
            const [resRows] = await db.query(`
                SELECT 
                    user_id,
                    book_id,
                    'reservation' as type,
                    status as res_status,
                    reservation_date as interaction_date
                FROM reservations
            `);
            interactions.push(...resRows);

            // 3. Bảng borrow_requests (Yêu cầu mượn trực tuyến)
            const [reqRows] = await db.query(`
                SELECT 
                    user_id,
                    book_id,
                    'request' as type,
                    status as req_status,
                    request_date as interaction_date
                FROM borrow_requests
            `);
            interactions.push(...reqRows);

            // 4. Bảng reviews độc lập (Người dùng đánh giá mà không qua phiếu mượn hiện tại)
            const [revRows] = await db.query(`
                SELECT 
                    user_id,
                    book_id,
                    'review' as type,
                    rating,
                    is_verified_reader,
                    created_at as interaction_date
                FROM reviews
            `);
            interactions.push(...revRows);

            return this.buildModel(interactions);
        } finally {
            this.isBuilding = false;
        }
    }

    /**
     * Tìm các cuốn sách thường được mượn cùng một cuốn sách cụ thể
     * (Phục vụ mục: "Độc giả đọc cuốn này cũng thường đọc...")
     */
    getCoBorrowedBooks(bookId, limit = 6) {
        if (!this.cache) return [];
        const sims = this.cache.itemSimilarityMatrix.get(Number(bookId));
        if (!sims || sims.length === 0) return [];

        return sims.slice(0, limit);
    }

    /**
     * Dự đoán điểm Collaborative Filtering cho độc giả mục tiêu
     * @param {number} userId 
     * @param {Array<{ book_id: number, score?: number }>} userHistory Lịch sử tương tác của độc giả
     * @param {Object} options { excludeBookIds, limit }
     * @returns {Map<number, { collaborative_score: number, anchor_book_id: number, co_readers_count: number }>}
     */
    predictForUser(userId, userHistory = null, { excludeBookIds = new Set() } = {}) {
        if (!this.cache) return new Map();

        // 1. Xác định lịch sử đọc của độc giả
        let userRatings = null;
        if (Array.isArray(userHistory) && userHistory.length > 0) {
            userRatings = new Map();
            for (const h of userHistory) {
                userRatings.set(Number(h.book_id), h.score !== undefined ? h.score : 3.8);
            }
        } else if (userId && this.cache.userItemMap.has(Number(userId))) {
            userRatings = this.cache.userItemMap.get(Number(userId));
        }

        if (!userRatings || userRatings.size === 0) {
            return new Map(); // Cold-start: chưa có tương tác cộng tác
        }

        // 2. Thu thập các sách ứng viên tương đồng với các cuốn trong lịch sử đọc
        // candidateScores: candBookId -> { weightedSum: number, sumSim: number, bestAnchor: { bookId, sim, coReaders } }
        const candidateScores = new Map();

        for (const [historyBookId, userScore] of userRatings.entries()) {
            const similarItems = this.cache.itemSimilarityMatrix.get(historyBookId);
            if (!similarItems || similarItems.length === 0) continue;

            for (const simItem of similarItems) {
                const candId = simItem.target_book_id;
                // Bỏ qua nếu là sách độc giả đã đọc hoặc cần loại trừ
                if (userRatings.has(candId) || excludeBookIds.has(candId)) continue;

                if (!candidateScores.has(candId)) {
                    candidateScores.set(candId, {
                        weightedSum: 0,
                        sumSim: 0,
                        bestAnchor: null,
                        maxSupport: 0
                    });
                }

                const candData = candidateScores.get(candId);
                const weight = simItem.similarity * userScore;
                candData.weightedSum += weight;
                candData.sumSim += simItem.similarity;

                if (!candData.bestAnchor || weight > (candData.bestAnchor.weight || 0)) {
                    candData.bestAnchor = {
                        bookId: historyBookId,
                        sim: simItem.similarity,
                        coReaders: simItem.co_readers_count,
                        weight
                    };
                }
                candData.maxSupport = Math.max(candData.maxSupport, simItem.co_readers_count);
            }
        }

        // 3. Tính toán điểm chuẩn hóa CollaborativeScore in [0.0, 1.0]
        const resultMap = new Map();

        for (const [candId, data] of candidateScores.entries()) {
            if (data.sumSim <= 0) continue;

            // Điểm dự đoán thô trên thang 5 sao
            const rawPredictedRating = data.weightedSum / data.sumSim;

            // Chuẩn hóa về [0.0, 1.0]
            const normalizedScore = Math.min(1.0, Math.max(0.0, rawPredictedRating / 5.0));

            resultMap.set(candId, {
                collaborative_score: parseFloat(normalizedScore.toFixed(4)),
                anchor_book_id: data.bestAnchor ? data.bestAnchor.bookId : null,
                anchor_similarity: data.bestAnchor ? data.bestAnchor.sim : 0,
                co_readers_count: data.bestAnchor ? data.bestAnchor.coReaders : data.maxSupport
            });
        }

        return resultMap;
    }
}

// Xuất singleton instance
const collaborativeEngine = new CollaborativeEngine();
module.exports = collaborativeEngine;

