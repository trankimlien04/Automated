/**
 * NATURAL LANGUAGE PROCESSING (NLP) SERVICE FOR VIETNAMESE BOOK RECOMMENDATION
 * - Chuẩn hóa văn bản tiếng Việt
 * - Tách từ & sinh cụm n-gram có ý nghĩa ngữ nghĩa
 * - Loại bỏ từ dừng (Stopwords tiếng Việt)
 * - Trích xuất từ khóa đặc trưng (Keyword Extraction)
 */

const VIETNAMESE_STOPWORDS = new Set([
    'va', 'hoac', 'cua', 'la', 'trong', 'mot', 'nhung', 'cac', 'co', 'duoc',
    'cho', 'voi', 've', 'nay', 'do', 'khi', 'tu', 'de', 'se', 'da',
    'dang', 'tai', 'nhu', 'theo', 'qua', 'cung', 'nguoi', 'viec', 'rat', 'ra',
    'len', 'xuong', 'lai', 'vao', 'den', 'thi', 'ma', 'neu', 'vi', 'do',
    'nen', 'tu', 'chinh', 'chi', 'du', 'boi', 'gi', 'nao', 'sao', 'ai',
    'day', 'kia', 'ay', 'nhat', 'hon', 'kem', 'qua', 'lam', 'qua', 'hay',
    'con', 'ma', 'khong', 'chua', 'chang', 'cung', 'chi', 'moi', 'da', 'dang',
    'va', 'hoac', 'nhung', 'song', 'tuy', 'du', 'cho', 'du', 'neu', 'gia',
    'su', 'ma', 'thi', 'la', 'vi', 'boi', 'do', 'vay', 'the', 'nen',
    'cuon', 'quyen', 'sach', 'tac', 'gia', 'tap', 'bo', 'chu', 'de', 'bai',
    'trang', 'phan', 'chuong', 'nha', 'xuat', 'ban', 'doc', 'gia', 'nam',
    // Dạng có dấu
    'và', 'hoặc', 'của', 'là', 'trong', 'một', 'những', 'các', 'có', 'được',
    'cho', 'với', 'về', 'này', 'đó', 'khi', 'từ', 'để', 'sẽ', 'đã',
    'đang', 'tại', 'như', 'theo', 'qua', 'cùng', 'người', 'việc', 'rất', 'ra',
    'lên', 'xuống', 'lại', 'vào', 'đến', 'thì', 'mà', 'nếu', 'vì', 'do',
    'nên', 'tự', 'chính', 'chỉ', 'dù', 'bởi', 'gì', 'nào', 'sao', 'ai',
    'đây', 'kia', 'ấy', 'nhất', 'hơn', 'kém', 'quá', 'lắm', 'quá', 'hay',
    'còn', 'mà', 'không', 'chưa', 'chẳng', 'cũng', 'chỉ', 'mới', 'đã', 'đang',
    'nhưng', 'song', 'tuy', 'dù', 'cho', 'dù', 'nếu', 'giá',
    'sự', 'thế', 'cuốn', 'quyển', 'sách', 'tác', 'giả', 'tập', 'bộ', 'chủ', 'đề', 'bài',
    'trang', 'phần', 'chương', 'nhà', 'xuất', 'bản', 'độc', 'giả', 'năm'
]);

// Danh sách các cụm từ ghép tiêu biểu trong văn học, kỹ năng, khoa học
const COMPOUND_PHRASES = [
    { pattern: /\btrí tuệ nhân tạo\b/gi, replacement: 'trí_tuệ_nhân_tạo' },
    { pattern: /\bphát triển bản thân\b/gi, replacement: 'phát_triển_bản_thân' },
    { pattern: /\bphát triển\b/gi, replacement: 'phát_triển' },
    { pattern: /\bkỹ năng mềm\b/gi, replacement: 'kỹ_năng_mềm' },
    { pattern: /\bkỹ năng\b/gi, replacement: 'kỹ_năng' },
    { pattern: /\bthói quen\b/gi, replacement: 'thói_quen' },
    { pattern: /\btài chính cá nhân\b/gi, replacement: 'tài_chính_cá_nhân' },
    { pattern: /\btài chính\b/gi, replacement: 'tài_chính' },
    { pattern: /\bkinh doanh\b/gi, replacement: 'kinh_doanh' },
    { pattern: /\bkhởi nghiệp\b/gi, replacement: 'khởi_nghiệp' },
    { pattern: /\btâm lý học\b/gi, replacement: 'tâm_lý_học' },
    { pattern: /\btâm lý\b/gi, replacement: 'tâm_lý' },
    { pattern: /\bkhoa học\b/gi, replacement: 'khoa_học' },
    { pattern: /\bcông nghệ\b/gi, replacement: 'công_nghệ' },
    { pattern: /\blịch sử\b/gi, replacement: 'lịch_sử' },
    { pattern: /\btriết học\b/gi, replacement: 'triết_học' },
    { pattern: /\btiểu thuyết\b/gi, replacement: 'tiểu_thuyết' },
    { pattern: /\bvăn học\b/gi, replacement: 'văn_học' },
    { pattern: /\btruyện tranh\b/gi, replacement: 'truyện_tranh' },
    { pattern: /\bthiếu nhi\b/gi, replacement: 'thiếu_nhi' },
    { pattern: /\bnghệ thuật\b/gi, replacement: 'nghệ_thuật' },
    { pattern: /\bthành công\b/gi, replacement: 'thành_công' },
    { pattern: /\blãnh đạo\b/gi, replacement: 'lãnh_đạo' },
    { pattern: /\bquản trị\b/gi, replacement: 'quản_trị' },
    { pattern: /\bgiao tiếp\b/gi, replacement: 'giao_tiếp' },
    { pattern: /\bđắc nhân tâm\b/gi, replacement: 'đắc_nhân_tâm' },
    { pattern: /\bhạnh phúc\b/gi, replacement: 'hạnh_phúc' },
    { pattern: /\btư duy\b/gi, replacement: 'tư_duy' },
    { pattern: /\bsáng tạo\b/gi, replacement: 'sáng_tạo' },
    { pattern: /\bchữa lành\b/gi, replacement: 'chữa_lành' },
    { pattern: /\bcảm xúc\b/gi, replacement: 'cảm_xúc' }
];

/**
 * Chuẩn hóa chuỗi văn bản (lowercase, gộp khoảng trắng, giữ chữ tiếng Việt)
 */
function cleanText(text) {
    if (!text || typeof text !== 'string') return '';
    return text
        .toLowerCase()
        .replace(/[.,\/#!$%\^&\*;:{}=\-_`~()?"'’“”\[\]]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Tách từ (Tokenize) văn bản có xử lý cụm từ tiếng Việt và loại bỏ Stopwords
 * @param {string} text 
 * @param {Object} options
 * @returns {string[]} Mảng các token hợp lệ
 */
function tokenize(text, options = {}) {
    if (!text) return [];
    
    let processed = cleanText(text);

    // Ghép các cụm từ phổ biến thành 1 token có dấu gạch dưới (VD: "thói quen" -> "thói_quen")
    for (const item of COMPOUND_PHRASES) {
        processed = processed.replace(item.pattern, item.replacement);
    }

    const words = processed.split(/\s+/).filter(Boolean);
    const tokens = [];

    for (const w of words) {
        // Lọc bỏ từ quá ngắn hoặc là stopwords
        if (w.length < 2 || w.length > 30) continue;
        if (/^\d+$/.test(w)) continue; // Bỏ số thuần túy
        if (VIETNAMESE_STOPWORDS.has(w)) continue;
        
        tokens.push(w);
    }

    return tokens;
}

/**
 * Đếm tần suất xuất hiện của từng token trong mảng
 * @param {string[]} tokens 
 * @returns {Map<string, number>}
 */
function getTermFrequencies(tokens) {
    const tfMap = new Map();
    for (const t of tokens) {
        tfMap.set(t, (tfMap.get(t) || 0) + 1);
    }
    return tfMap;
}

/**
 * Trích xuất N từ khóa có tần suất cao nhất
 */
function extractTopTerms(tokens, maxCount = 5) {
    const tfMap = getTermFrequencies(tokens);
    return Array.from(tfMap.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, maxCount)
        .map(([term]) => term.replace(/_/g, ' '));
}

/**
 * Loại bỏ dấu tiếng Việt để phục vụ so khớp mờ và không dấu
 */
function removeVietnameseDiacritics(str) {
    if (!str || typeof str !== 'string') return '';
    return str
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D');
}

module.exports = {
    cleanText,
    tokenize,
    getTermFrequencies,
    extractTopTerms,
    removeVietnameseDiacritics,
    VIETNAMESE_STOPWORDS
};

