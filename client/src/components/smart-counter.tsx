import { useState, useEffect, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import {
  Scan, QrCode, Search, User, BookOpen, Clock, AlertTriangle,
  CheckCircle2, ArrowRightLeft, Zap, Trash2, X, RefreshCw,
  Camera, Check, ChevronRight, FileSpreadsheet, ShieldAlert,
  CreditCard, Banknote, Sparkles, AlertCircle, ArrowUpRight, Upload, Wallet, MapPin,
  Inbox
} from "lucide-react";
import { QRCodeCanvas } from "qrcode.react";
import api from "@/services/api";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { Html5Qrcode } from "html5-qrcode";
import { stopHtml5QrcodeSafely } from "@/utils/cameraManager";
import { ExitPassModal } from "@/components/exit-pass-modal";
import { ReturnSlipModal, type ReturnSlipData } from "@/components/return-slip-modal";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { LibraryMiniMapModal } from "@/components/library-mini-map-modal";
import { BookDropAuditModal } from "@/components/book-drop-audit-modal";

// Tạo âm thanh phản hồi (bíp) qua Web Audio API khi quét mã tại quầy
const playTone = (type: "beep" | "success" | "error") => {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (type === "beep") {
      osc.frequency.setValueAtTime(800, ctx.currentTime);
      gain.gain.setValueAtTime(0.15, ctx.currentTime);
      osc.start();
      osc.stop(ctx.currentTime + 0.08);
    } else if (type === "success") {
      osc.frequency.setValueAtTime(600, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1000, ctx.currentTime + 0.15);
      gain.gain.setValueAtTime(0.15, ctx.currentTime);
      osc.start();
      osc.stop(ctx.currentTime + 0.2);
    } else if (type === "error") {
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(220, ctx.currentTime);
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      osc.start();
      osc.stop(ctx.currentTime + 0.25);
    }
  } catch (e) {
    // Trình duyệt có thể chưa cho phát âm thanh trước khi người dùng tương tác
  }
};

interface BasketItem {
  id: string; // unique key in basket
  actionType: "borrow" | "return" | "reservation" | "draft";
  bookId: number;
  bookTitle: string;
  copyQr: string;
  coverImage?: string;
  dueDate?: string;
  borrowDate?: string;
  overdueDays?: number;
  reservationId?: number;
  location?: string;
  draftCode?: string;
  draftId?: number;
  borrowRecordId?: number;
  borrowSlipCode?: string | null;
  returnCondition?: "normal" | "damaged" | "lost";
  conditionNote?: string;
  returnMethod?: "counter";
  borrowerName?: string;
  borrowerCardNumber?: string;
  isDropBox?: boolean;
  dropBoxAt?: string;
}

interface ScannedReader {
  id: number;
  full_name: string;
  card_number: string;
  email?: string;
  phone?: string;
  status: string;
  maxBooksAllowed?: number;
  activeBorrowCount?: number;
  canBorrow?: boolean;
  borrowBlockReason?: string | null;
  activeBorrows?: any[];
  readyReservations?: any[];
  circulationStatus?: {
    primaryStatus?: string;
    restrictions?: string[];
    isOverdue?: boolean;
    overdueCount?: number;
    isSuspended?: boolean;
    suspendedUntil?: string | null;
    suspendedUntilFormatted?: string | null;
    suspensionRemainingDays?: number;
    isPendingRemediation?: boolean;
    pendingRemediationCount?: number;
    eligibleToBorrow?: boolean;
    eligibleToReserve?: boolean;
    blockReason?: string | null;
  } | null;
  overdueLoansCount?: number;
  activeDraft?: any;
  activeExitPass?: any;
  exitPasses?: any[];
  returnSlips?: ReturnSlipData[];
  recentHistory?: any[];
  dropBoxPendingLoans?: any[];
}

interface RecentTransaction {
  id: number;
  borrow_date: string;
  due_date?: string;
  status: string;
  reader_name: string;
  card_number: string;
  reader_phone?: string;
  reader_status?: string;
  book_title: string;
  qr_code: string;
  pass_code?: string | null;
}

export function SmartCounter() {
  const { user } = useAuth();
  const [scanInput, setScanInput] = useState("");
  const [isProcessingScan, setIsProcessingScan] = useState(false);
  const scanInputRef = useRef<HTMLInputElement>(null);

  // Trạng thái đang làm việc tại quầy lưu thông
  const [currentReader, setCurrentReader] = useState<ScannedReader | null>(null);
  const [basket, setBasket] = useState<BasketItem[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Trạng thái hộp thoại hiển thị Phiếu mượn và Phiếu trả
  const [exitPassModalOpen, setExitPassModalOpen] = useState(false);
  const [exitPassData, setExitPassData] = useState<any>(null);
  const [returnSlipModalOpen, setReturnSlipModalOpen] = useState(false);
  const [returnSlipData, setReturnSlipData] = useState<ReturnSlipData | null>(null);

  // Hộp thoại bật Camera quét QR
  const [cameraOpen, setCameraOpen] = useState(false);
  const [isCameraRunning, setIsCameraRunning] = useState(false);
  const html5QrCodeRef = useRef<Html5Qrcode | null>(null);
  const cameraFileInputRef = useRef<HTMLInputElement>(null);

  // Hộp thoại duyệt phiếu mượn nháp online và đối chiếu bản sao sách vật lý
  const [draftApprovalModalOpen, setDraftApprovalModalOpen] = useState(false);
  const [targetDraftData, setTargetDraftData] = useState<any>(null);
  const [copyOverrides, setCopyOverrides] = useState<Record<number, string>>({});
  const [draftBatchScanMode, setDraftBatchScanMode] = useState(false);
  const draftBatchScanModeRef = useRef<boolean>(false);
  const copyOverridesRef = useRef<Record<number, string>>({});
  const targetDraftDataRef = useRef<any>(null);
  const lastDraftScanRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });

  useEffect(() => {
    copyOverridesRef.current = copyOverrides;
  }, [copyOverrides]);

  useEffect(() => {
    targetDraftDataRef.current = targetDraftData;
  }, [targetDraftData]);
  const [isApprovingDraft, setIsApprovingDraft] = useState(false);
  const [pendingDrafts, setPendingDrafts] = useState<any[]>([]);
  const [pendingDraftsModalOpen, setPendingDraftsModalOpen] = useState(false);
  const [isRefreshingDrafts, setIsRefreshingDrafts] = useState(false);

  // Hộp thoại bản đồ Mini Map chỉ vị trí kệ sách
  const [miniMapOpen, setMiniMapOpen] = useState(false);
  const [miniMapTarget, setMiniMapTarget] = useState<{ location?: string; title?: string; cover?: string }>({});

  const [searchParams] = useSearchParams();
  const [bookDropModalOpen, setBookDropModalOpen] = useState(false);
  const [dropBoxPendingCount, setDropBoxPendingCount] = useState(0);
  const [isRefreshingDropBox, setIsRefreshingDropBox] = useState(false);

  // 5 giao dịch gần nhất tại quầy để kiểm tra nhanh
  const [recentTransactions, setRecentTransactions] = useState<RecentTransaction[]>([]);
  const [workspaceTab, setWorkspaceTab] = useState<"basket" | "borrowing" | "documents">("basket");

  const formatViDate = (val?: string | null) => {
    if (!val) return "—";
    if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(val.trim())) return val.trim();
    const d = new Date(val);
    if (isNaN(d.getTime())) return val;
    return d.toLocaleDateString("vi-VN");
  };

  const fetchRecentHistory = async () => {
    try {
      const res = await api.get("/borrow/records");
      if (Array.isArray(res.data)) {
        const seen = new Set<number>();
        const deduped: RecentTransaction[] = [];
        for (const r of res.data) {
          if (!seen.has(r.id)) {
            seen.add(r.id);
            const suffix = (r.card_number || "").replace(/\D/g, "").replace(/^0+/, "") || String(r.id);
            const passCode = r.pass_code
              ? r.pass_code.replace(/^PASS-EXP-/i, "PM-BRW-")
              : `PM-BRW-${String(r.id).padStart(4, "0")}-${suffix}`;
            deduped.push({ ...r, pass_code: passCode });
          }
        }
        const getLatestTs = (r: any) => {
          const candidates = [r.return_date, r.drop_box_audited_at, r.drop_box_at, r.borrow_date];
          let maxTs = 0;
          for (const c of candidates) {
            if (!c) continue;
            const t = new Date(c).getTime();
            if (!isNaN(t) && t > maxTs) maxTs = t;
          }
          return maxTs;
        };
        deduped.sort((a, b) => getLatestTs(b) - getLatestTs(a) || b.id - a.id);
        setRecentTransactions(deduped.slice(0, 5));
      }
    } catch (e) {
      console.error(e);
    }
  };

  const fetchDropBoxCount = async () => {
    try {
      setIsRefreshingDropBox(true);
      const res = await api.get("/borrow/drop-box-items");
      if (Array.isArray(res.data)) {
        setDropBoxPendingCount(res.data.length);
      }
    } catch (e) {
      console.error("Lỗi khi tải danh sách sách trong hòm 24/7:", e);
    } finally {
      setIsRefreshingDropBox(false);
    }
  };

  const fetchPendingDrafts = async () => {
    try {
      setIsRefreshingDrafts(true);
      const res = await api.get("/borrow/drafts/pending-list");
      setPendingDrafts(res.data || []);
    } catch (e) {
      console.error("Lỗi khi tải hàng đợi phiếu mượn online:", e);
    } finally {
      setIsRefreshingDrafts(false);
    }
  };

  const handleOpenPendingDraftsModal = async () => {
    await fetchPendingDrafts();
    setPendingDraftsModalOpen(true);
  };

  useEffect(() => {
    if (searchParams.get("mode") === "dropbox") {
      setBookDropModalOpen(true);
    }
  }, [searchParams]);

  useEffect(() => {
    fetchRecentHistory();
    fetchPendingDrafts();
    fetchDropBoxCount();

    // Tự động đồng bộ phiếu nháp chờ duyệt và số lượng Hòm trả 24/7 mỗi 8 giây
    const syncInterval = setInterval(() => {
      fetchPendingDrafts();
      fetchDropBoxCount();
    }, 8000);

    // Tự động đưa con trỏ vào ô quét mã khi mở quầy
    scanInputRef.current?.focus();

    return () => clearInterval(syncInterval);
  }, []);

  // Phím tắt toàn cục (F2: vào ô quét, F9: hoàn tất phiên, Esc: làm mới quầy)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F2") {
        e.preventDefault();
        scanInputRef.current?.focus();
        scanInputRef.current?.select();
      } else if (e.key === "F9") {
        e.preventDefault();
        if (basket.length > 0 && !isSubmitting) {
          handleCompleteSession();
        }
      } else if (e.key === "Escape") {
        if (basket.length > 0 || currentReader) {
          handleResetDesk();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [basket, currentReader, isSubmitting]);

  // Tải thông tin độc giả theo mã thẻ thư viện
  const loadReaderProfile = async (cardNumber: string, autoPopulateDraft = true) => {
    try {
      const cleanCode = cardNumber.trim();
      const res = await api.get(`/borrow/reader-checkout-info/${encodeURIComponent(cleanCode)}`);
      const data = res.data;
      const readerObj = data?.reader || data?.user;
      if (data && readerObj) {
        const readerData: ScannedReader = {
          id: readerObj.id,
          full_name: readerObj.full_name,
          card_number: readerObj.card_number,
          email: readerObj.email,
          phone: readerObj.phone,
          status: readerObj.status,
          maxBooksAllowed: data.maxBooks || data.maxBooksAllowed || 5,
          activeBorrowCount: (data.activeBorrows ? data.activeBorrows.length : (data.activeBorrowCount || 0)),
          canBorrow: data.canBorrow !== false,
          borrowBlockReason: data.borrowBlockReason,
          activeBorrows: data.activeBorrows || [],
          readyReservations: data.readyReservations || [],
          circulationStatus: data.circulationStatus || null,
          overdueLoansCount: data.overdueLoansCount || 0,
          activeDraft: data.activeDraft || null,
          activeExitPass: data.activeExitPass || null,
          exitPasses: data.exitPasses || (data.activeExitPass ? [data.activeExitPass] : []),
          returnSlips: data.returnSlips || [],
          recentHistory: data.recentHistory || [],
          dropBoxPendingLoans: data.dropBoxPendingLoans || []
        };

        setCurrentReader(readerData);
        playTone("beep");

        // Tự động gắn các sách mượn đang có trong giỏ vào độc giả vừa quét thẻ
        setBasket(prev => {
          const hasBorrowItems = prev.some(it => it.actionType === "borrow" && !it.borrowerCardNumber);
          if (hasBorrowItems) {
            return prev.map(it => {
              if (it.actionType === "borrow" && !it.borrowerCardNumber) {
                return {
                  ...it,
                  borrowerName: readerData.full_name,
                  borrowerCardNumber: readerData.card_number
                };
              }
              return it;
            });
          }
          return prev;
        });

        // Tự động nạp các sách đã đối chiếu từ phiếu nháp vào giỏ để thủ thư chốt 1 chạm
        if (autoPopulateDraft && data.activeDraft && data.activeDraft.items && data.activeDraft.items.length > 0) {
          const verifiedItems = data.activeDraft.items.filter((it: any) => it.copy_qr_code);
          if (verifiedItems.length > 0) {
            setBasket(prev => {
              const newItems = verifiedItems
                .filter((it: any) => !prev.some(b => b.copyQr === it.copy_qr_code))
                .map((it: any) => ({
                  id: `draft-${it.copy_qr_code}`,
                  actionType: "draft" as const,
                  bookId: it.book_id,
                  bookTitle: it.book_title,
                  copyQr: it.copy_qr_code,
                  coverImage: it.cover_image,
                  location: it.location,
                  draftCode: data.activeDraft.draft_code,
                  draftId: data.activeDraft.id,
                  borrowerName: readerData.full_name,
                  borrowerCardNumber: readerData.card_number
                }));
              return [...prev, ...newItems];
            });
            toast.success(`Đã nạp hồ sơ: ${readerData.full_name} (${readerData.card_number}) kèm Phiếu Mượn Online ${data.activeDraft.draft_code}!`);
            return true;
          }
        }

        toast.success(`Đã nạp hồ sơ độc giả: ${readerData.full_name} (${readerData.card_number})`);
        return true;
      }
      return false;
    } catch (error: any) {
      playTone("error");
      toast.error(error.response?.data?.message || "Không tìm thấy hồ sơ độc giả với mã này");
      return false;
    }
  };

  // Mở hộp thoại Phê Duyệt Phiếu Mượn Online (1-Chạm) & Đối Soát Mã Tem Gáy Sách Tại Quầy
  const handleOpenDraftByCode = async (draftCode: string) => {
    try {
      const res = await api.get(`/borrow/drafts/${encodeURIComponent(draftCode)}`);
      const data = res.data;
      const isDraftOverLimit =
        (data.activeBorrowsCount ?? data.eligibility?.activeCount ?? 0) +
          (data.items?.length || data.draft?.items?.length || 0) >
        (data.maxBooks ?? data.eligibility?.maxBooks ?? 5);

      const normalizedData = {
        ...data,
        items: data.items || data.draft?.items || [],
        reader: data.reader || {
          id: data.draft?.reader_id,
          full_name: data.draft?.reader_name,
          card_number: data.draft?.card_number,
          email: data.draft?.reader_email,
        },
        draft: data.draft || data,
        eligibility: {
          ...data.eligibility,
          canBorrow: data.eligibility?.canBorrow !== false && !isDraftOverLimit,
          borrowBlockReason: isDraftOverLimit
            ? `Vượt quá giới hạn mượn sách! Độc giả hiện đang giữ ${data.activeBorrowsCount ?? data.eligibility?.activeCount ?? 0}/${data.maxBooks ?? data.eligibility?.maxBooks ?? 5} cuốn. Phiếu mượn gồm ${data.items?.length || data.draft?.items?.length || 0} cuốn sẽ vượt hạn mức tối đa (${data.maxBooks ?? data.eligibility?.maxBooks ?? 5} cuốn/độc giả). Cần trả bớt sách trước khi duyệt mượn thêm!`
            : data.eligibility?.borrowBlockReason
        },
        activeBorrowsCount: data.activeBorrowsCount ?? data.eligibility?.activeCount ?? 0,
        maxBooks: data.maxBooks ?? data.eligibility?.maxBooks ?? 5
      };

      setTargetDraftData(normalizedData);
      setCopyOverrides({});
      setDraftApprovalModalOpen(true);
      playTone("beep");

      if (isDraftOverLimit || data.eligibility?.canBorrow === false) {
        toast.error(
          normalizedData.eligibility?.borrowBlockReason ||
            "Cảnh báo: Độc giả đã đạt giới hạn mượn sách hoặc phiếu mượn vượt quá hạn mức tối đa!",
          { duration: 6000 }
        );
      } else {
        toast.success(`Đã tải phiếu mượn online: ${draftCode}`);
      }
    } catch (err: any) {
      playTone("error");
      toast.error(err.response?.data?.message || `Không tìm thấy phiếu mượn online [${draftCode}]`);
    }
  };

  const handleConfirmApproveDraft = async () => {
    if (!targetDraftData) return;
    const isDraftOverLimit =
      (targetDraftData.activeBorrowsCount || 0) +
        (targetDraftData.items?.length || 0) >
      (targetDraftData.maxBooks || 5);

    if (isDraftOverLimit || targetDraftData.eligibility?.canBorrow === false) {
      toast.error(
        targetDraftData.eligibility?.borrowBlockReason ||
          "Không thể phê duyệt! Độc giả đã đạt giới hạn mượn sách tối đa.",
        { duration: 6000 }
      );
      return;
    }

    setIsApprovingDraft(true);
    try {
      const draftCode = targetDraftData.draft.draft_code;
      // Xóa ngay phiếu nháp vừa duyệt khỏi hàng chờ trên giao diện
      setPendingDrafts(prev => prev.filter(d => d.draft_code !== draftCode));

      const res = await api.post(`/borrow/drafts/${encodeURIComponent(draftCode)}/approve`, {
        copyOverrides
      });
      playTone("success");
      toast.success(res.data.message || `Đã duyệt xuất kho thành công cho độc giả ${targetDraftData.draft.reader_name}!`);

      if (res.data?.exitPass) {
        setExitPassData(res.data.exitPass);
        setExitPassModalOpen(true);
      }

      setDraftApprovalModalOpen(false);
      setTargetDraftData(null);
      setCopyOverrides({});

      fetchRecentHistory();
      await fetchPendingDrafts();

      if (currentReader) {
        await loadReaderProfile(currentReader.card_number, false);
      }
    } catch (err: any) {
      playTone("error");
      toast.error(err.response?.data?.message || "Không thể phê duyệt phiếu mượn online");
      await fetchPendingDrafts();
    } finally {
      setIsApprovingDraft(false);
    }
  };

  const handleLoadDraftToBasket = (draft: any) => {
    if (!draft || !draft.items) return;
    const itemsToAdd: BasketItem[] = [];
    draft.items.forEach((it: any) => {
      const copyQr = it.copy_qr_code || `PENDING-BK-${it.book_id}`;
      if (!basket.some(b => b.copyQr === copyQr)) {
        itemsToAdd.push({
          id: `draft-${copyQr}`,
          actionType: "draft",
          bookId: it.book_id,
          bookTitle: it.book_title,
          copyQr: copyQr,
          coverImage: it.cover_image,
          location: it.location,
          draftCode: draft.draft_code,
          draftId: draft.id,
          borrowerName: draft.reader_name || currentReader?.full_name,
          borrowerCardNumber: draft.card_number || currentReader?.card_number
        });
      }
    });
    if (itemsToAdd.length > 0) {
      setBasket(prev => [...prev, ...itemsToAdd]);
      playTone("beep");
      toast.success(`Đã nạp ${itemsToAdd.length} cuốn sách từ Phiếu Mượn Online ${draft.draft_code} vào giỏ!`);
    } else {
      toast.info("Các sách trong phiếu đã có trong giỏ giao dịch.");
    }
  };

  const handleQuickApproveDraft = async (draftCode: string) => {
    try {
      setIsSubmitting(true);
      // Xóa ngay mục vừa xử lý khỏi hàng chờ trên giao diện
      setPendingDrafts(prev => prev.filter(d => d.draft_code !== draftCode));

      const res = await api.post(`/borrow/drafts/${encodeURIComponent(draftCode)}/approve`);
      playTone("success");
      toast.success(res.data.message || `Đã duyệt thành công phiếu mượn online ${draftCode}!`);
      if (res.data?.exitPass) {
        setExitPassData(res.data.exitPass);
        setExitPassModalOpen(true);
      }
      setBasket(prev => prev.filter(i => i.actionType !== "draft"));
      if (currentReader) {
        await loadReaderProfile(currentReader.card_number, false);
      }
      fetchRecentHistory();
      await fetchPendingDrafts();
    } catch (err: any) {
      playTone("error");
      toast.error(err.response?.data?.message || "Không thể phê duyệt phiếu mượn online");
      await fetchPendingDrafts();
    } finally {
      setIsSubmitting(false);
    }
  };

  const resolveLoanSlipCode = (qrCode?: string | null, directSlipCode?: string | null) => {
    if (directSlipCode) return String(directSlipCode).replace(/^PASS-EXP-/i, "PM-BRW-");
    if (!qrCode || !currentReader?.exitPasses) return null;
    const found = currentReader.exitPasses.find((ep: any) =>
      Array.isArray(ep.items) &&
      ep.items.some((it: any) => (it.copyQr || it.qr_code || it.copy_qr_code) === qrCode)
    );
    return found?.pass_code ? String(found.pass_code).replace(/^PASS-EXP-/i, "PM-BRW-") : null;
  };

  // Thêm 1 cuốn đang mượn vào Giỏ nhận trả
  const addLoanToReturnBasket = (loan: any) => {
    if (basket.some(item => item.copyQr === loan.qr_code)) {
      toast.warning(`Ấn phẩm [${loan.qr_code}] đã có trong giỏ trả sách!`);
      return;
    }
    const overdueDays = loan.overdue_days || 0;
    const borrowSlipCode = resolveLoanSlipCode(loan.qr_code, loan.pass_code);

    const newItem: BasketItem = {
      id: `ret-${loan.qr_code}`,
      actionType: "return",
      bookId: loan.book_id || loan.bookId,
      bookTitle: loan.book_title || loan.bookTitle,
      copyQr: loan.qr_code,
      coverImage: loan.cover_image,
      borrowDate: loan.borrow_date,
      dueDate: loan.due_date,
      overdueDays: overdueDays,
      location: loan.location,
      borrowRecordId: loan.id,
      borrowSlipCode,
      returnCondition: "normal",
      conditionNote: "",
      returnMethod: "counter",
      borrowerName: currentReader?.full_name || loan.reader_name,
      borrowerCardNumber: currentReader?.card_number || loan.card_number
    };

    setBasket(prev => [...prev, newItem]);
    playTone("beep");
    toast.info(
      `🔄 Nghiệp vụ: TRẢ SÁCH — Đã thêm vào giỏ cuốn «${newItem.bookTitle}»${borrowSlipCode ? ` (${borrowSlipCode})` : ""}`
    );
  };

  // Thêm toàn bộ sách đang mượn của độc giả hiện tại vào Giỏ nhận trả
  const handleReturnAllBorrows = () => {
    if (!currentReader?.activeBorrows || currentReader.activeBorrows.length === 0) return;
    let addedCount = 0;
    const newItems: BasketItem[] = [];

    for (const loan of currentReader.activeBorrows) {
      if (!basket.some(item => item.copyQr === loan.qr_code)) {
        const overdueDays = loan.overdue_days || 0;
        const borrowSlipCode = resolveLoanSlipCode(loan.qr_code, loan.pass_code);

        newItems.push({
          id: `ret-${loan.qr_code}`,
          actionType: "return",
          bookId: loan.book_id || loan.bookId,
          bookTitle: loan.book_title || loan.bookTitle,
          copyQr: loan.qr_code,
          coverImage: loan.cover_image,
          borrowDate: loan.borrow_date,
          dueDate: loan.due_date,
          overdueDays: overdueDays,
          location: loan.location,
          borrowRecordId: loan.id,
          borrowSlipCode,
          returnCondition: "normal",
          conditionNote: "",
          returnMethod: "counter",
          borrowerName: currentReader.full_name,
          borrowerCardNumber: currentReader.card_number
        });
        addedCount++;
      }
    }

    if (addedCount > 0) {
      setBasket(prev => [...prev, ...newItems]);
      playTone("beep");
      toast.success(`Đã thêm ${addedCount} cuốn sách vào giỏ TRẢ SÁCH cho bạn đọc ${currentReader.full_name}!`);
    } else {
      toast.info("Tất cả sách đang mượn đã có trong giỏ trả.");
    }
  };

  // Tra cứu & Mở Phiếu mượn chính thức (PM-BRW-...) để đối soát khi cần thiết
  const handleVerifyAndOpenBorrowSlip = async (passCode: string, fallbackTx?: RecentTransaction) => {
    try {
      const res = await api.post("/borrow/exit-passes/verify", { passCode: passCode.trim() });
      const data = res.data;
      if (data?.pass) {
        setExitPassData(data.pass);
        setExitPassModalOpen(true);
        playTone("beep");
        toast.success(data.message || `Đã mở Phiếu mượn chính thức [${data.pass.pass_code}] để đối soát!`);
        if (data.pass.card_number && (!currentReader || currentReader.card_number !== data.pass.card_number)) {
          await loadReaderProfile(data.pass.card_number, false);
        }
        return true;
      }
    } catch (err: any) {
      // Xử lý dự phòng nếu là phiếu mượn gom nhóm tự động
    }

    if (fallbackTx) {
      setExitPassData({
        pass_code: passCode,
        reader_name: fallbackTx.reader_name,
        card_number: fallbackTx.card_number,
        reader_phone:
          fallbackTx.reader_phone ||
          (currentReader?.card_number === fallbackTx.card_number ? currentReader?.phone : undefined),
        reader_status:
          fallbackTx.reader_status ||
          (currentReader?.card_number === fallbackTx.card_number ? currentReader?.status : undefined),
        created_at: fallbackTx.borrow_date,
        borrowDate: formatViDate(fallbackTx.borrow_date),
        dueDate: fallbackTx.due_date ? formatViDate(fallbackTx.due_date) : undefined,
        librarianName: "Trần Thủ Thư",
        book_count: 1,
        items: [
          {
            title: fallbackTx.book_title,
            book_title: fallbackTx.book_title,
            qr_code: fallbackTx.qr_code,
            copyQr: fallbackTx.qr_code
          }
        ]
      });
      setExitPassModalOpen(true);
      playTone("beep");
      return true;
    }

    playTone("error");
    toast.error(`Không tìm thấy Phiếu mượn chính thức [${passCode}]`);
    return false;
  };

  // Tra cứu & Mở Phiếu trả sách điện tử (RT-...) để đối soát
  const handleOpenReturnSlipByCode = async (returnCode: string) => {
    try {
      const res = await api.get(`/borrow/return-slips/${encodeURIComponent(returnCode.trim())}`);
      if (res.data) {
        setReturnSlipData(res.data);
        setReturnSlipModalOpen(true);
        playTone("beep");
        toast.success(`Đã mở Phiếu trả sách [${res.data.return_code || returnCode}]!`);
        if (res.data.card_number && (!currentReader || currentReader.card_number !== res.data.card_number)) {
          await loadReaderProfile(res.data.card_number, false);
        }
        return true;
      }
    } catch (err: any) {
      playTone("error");
      toast.error(err.response?.data?.message || `Không tìm thấy Phiếu trả sách [${returnCode}]`);
    }
    return false;
  };

  // Bộ xử lý quét mã đa năng trung tâm (tự phân loại mã thẻ, sách, phiếu)
  const handleProcessCode = async (rawCode: string) => {
    const code = rawCode.trim();
    if (!code) return;

    setIsProcessingScan(true);
    setScanInput("");

    try {
      const upperCode = code.toUpperCase();

      // 00. Kiểm tra xem mã có phải Phiếu trả chính thức (RT-...) không
      if (upperCode.startsWith("RT-")) {
        await handleOpenReturnSlipByCode(code);
        setIsProcessingScan(false);
        scanInputRef.current?.focus();
        return;
      }

      // 0a. Kiểm tra xem mã có phải Phiếu mượn chính thức (PM-BRW-... hoặc PASS-EXP-...) không
      if (upperCode.startsWith("PM-BRW-") || upperCode.startsWith("PASS-EXP-")) {
        await handleVerifyAndOpenBorrowSlip(code);
        setIsProcessingScan(false);
        scanInputRef.current?.focus();
        return;
      }

      // 0. Kiểm tra xem mã có phải Phiếu mượn nháp (DRAFT-BRW-... / DRAFT-... / BRW-...) không
      if (upperCode.startsWith("DRAFT-BRW-") || upperCode.startsWith("DRAFT-") || upperCode.startsWith("BRW-")) {
        await handleOpenDraftByCode(code);
        setIsProcessingScan(false);
        scanInputRef.current?.focus();
        return;
      }

      // 0b. Kiểm tra xem mã có phải Phiếu đặt trước (TICKET-RES-... hoặc RESV-...) không
      if (upperCode.startsWith("TICKET-RES-") || upperCode.startsWith("TICKET-") || upperCode.startsWith("RESV-") || upperCode.startsWith("RES-")) {
        const isLoaded = await loadReaderProfile(code, true);
        if (isLoaded) {
          setIsProcessingScan(false);
          scanInputRef.current?.focus();
          return;
        }
      }

      // 1. Kiểm tra xem mã có chắc chắn là mã thẻ Độc giả hay không
      const isExplicitReaderCode =
        upperCode.startsWith("LIB-RD-") ||
        upperCode.startsWith("RD-") ||
        upperCode.startsWith("READER-") ||
        upperCode.startsWith("USER-") ||
        upperCode.startsWith("UID-");

      // Hoặc nếu chưa chọn độc giả nào và mã quét không phải mã sách:
      const isPossibleReaderCode =
        !currentReader &&
        !upperCode.startsWith("QR-BK-") &&
        !upperCode.startsWith("BK-") &&
        !upperCode.startsWith("BC-") &&
        !upperCode.startsWith("LIB-BK-") &&
        !upperCode.includes("-BK-");

      if (isExplicitReaderCode || isPossibleReaderCode) {
        const isReaderLoaded = await loadReaderProfile(code);
        if (isReaderLoaded) {
          setIsProcessingScan(false);
          scanInputRef.current?.focus();
          return;
        }
        // Nếu đúng định dạng mã độc giả nhưng không tìm thấy thì dừng tại đây
        if (isExplicitReaderCode) {
          setIsProcessingScan(false);
          scanInputRef.current?.focus();
          return;
        }
      }

      // 2. Ngược lại, kiểm tra xem mã có phải mã QR bản sao sách không
      const copyRes = await api.get(`/borrow/check-copy/${encodeURIComponent(code)}`);
      const copy = copyRes.data;

      if (!copy) {
        playTone("error");
        toast.error(`Mã [${code}] không tồn tại trên hệ thống`);
        setIsProcessingScan(false);
        return;
      }

      // Kiểm tra xem bản sao sách đã có sẵn trong giỏ giao dịch chưa
      if (basket.some(item => item.copyQr === copy.qr_code)) {
        playTone("error");
        toast.warning(`Ấn phẩm [${copy.qr_code}] đã có trong giỏ xử lý lượt này!`);
        setIsProcessingScan(false);
        return;
      }

      // LOGIC PHÂN LUỒNG: HÒM TRẢ 24/7 vs NHẬN TRẢ vs MƯỢN MỚI vs ĐẶT TRƯỚC
      if (copy.is_drop_box_pending || copy.status === "returned_drop_box") {
        const borrowerCard = copy.borrower_card_number;
        const borrowerName = copy.borrower_name;
        if (borrowerCard && (!currentReader || currentReader.card_number !== borrowerCard)) {
          await loadReaderProfile(borrowerCard, false);
        }
        playTone("beep");
        toast.info(
          `📦 Ấn phẩm «${copy.book_title}» (${copy.qr_code}) đã được thả vào Hòm trả 24/7! Đang mở hộp thoại đối soát kiểm kê...`,
          { duration: 4000 }
        );
        setBookDropModalOpen(true);
        setIsProcessingScan(false);
        scanInputRef.current?.focus();
        return;
      }

      const isCurrentlyBorrowed = copy.status === "borrowed" || Boolean(copy.active_borrow_id) || Boolean(copy.borrower_card_number);

      // ==========================================
      // PHÂN HỆ 1: NGHIỆP VỤ TRẢ SÁCH (RETURN)
      // ==========================================
      if (isCurrentlyBorrowed) {
        // Tự động tải đầy đủ thông tin bạn đọc đang mượn ấn phẩm này lên khung hồ sơ bên trái
        const borrowerCard = copy.borrower_card_number;
        const borrowerName = copy.borrower_name;

        if (borrowerCard && (!currentReader || currentReader.card_number !== borrowerCard)) {
          await loadReaderProfile(borrowerCard, false);
        }

        const overdueDays = copy.due_date
          ? Math.max(0, Math.floor((new Date(new Date().setHours(0, 0, 0, 0)).getTime() - new Date(new Date(copy.due_date).setHours(0, 0, 0, 0)).getTime()) / (1000 * 60 * 60 * 24)))
          : 0;
        const borrowSlipCode = resolveLoanSlipCode(copy.qr_code, copy.pass_code);

        const newItem: BasketItem = {
          id: `ret-${copy.qr_code}`,
          actionType: "return",
          bookId: copy.book_id,
          bookTitle: copy.book_title,
          copyQr: copy.qr_code,
          coverImage: copy.cover_image,
          borrowDate: copy.borrow_date,
          dueDate: copy.due_date,
          overdueDays,
          location: copy.location,
          borrowRecordId: copy.borrow_record_id || copy.active_borrow_id,
          borrowSlipCode,
          returnCondition: "normal",
          conditionNote: "",
          returnMethod: "counter",
          borrowerName: borrowerName || currentReader?.full_name,
          borrowerCardNumber: borrowerCard || currentReader?.card_number
        };

        setBasket(prev => [...prev, newItem]);
        playTone("beep");
        toast.success(
          `🔄 Nghiệp vụ: TRẢ SÁCH — Đã nhận ấn phẩm «${copy.book_title}»${borrowSlipCode ? ` (${borrowSlipCode})` : ""} từ bạn đọc ${borrowerName || "độc giả"}${borrowerCard ? ` (${borrowerCard})` : ""}!${overdueDays > 0 ? ` [Trễ hạn ${overdueDays} ngày — Áp dụng quy chế tạm ngưng lưu thông nếu vượt ngưỡng]` : ""}`
        );
        setIsProcessingScan(false);
        scanInputRef.current?.focus();
        return;
      }

      // ==========================================
      // PHÂN HỆ 2: NHẬN SÁCH ĐẶT TRƯỚC (RESERVATION)
      // ==========================================
      if (currentReader && currentReader.readyReservations?.some(r => r.book_id === copy.book_id)) {
        const matchedResv = currentReader.readyReservations.find(r => r.book_id === copy.book_id);
        const newItem: BasketItem = {
          id: `resv-${copy.qr_code}`,
          actionType: "reservation",
          bookId: copy.book_id,
          bookTitle: copy.book_title,
          copyQr: copy.qr_code,
          coverImage: copy.cover_image,
          reservationId: matchedResv.reservation_id,
          location: copy.location,
          borrowerName: currentReader.full_name,
          borrowerCardNumber: currentReader.card_number
        };

        setBasket(prev => [...prev, newItem]);
        playTone("beep");
        toast.success(`✨ Nghiệp vụ: NHẬN ĐẶT TRƯỚC — Đã thêm cuốn «${copy.book_title}» cho bạn đọc ${currentReader.full_name}!`);
        setIsProcessingScan(false);
        scanInputRef.current?.focus();
        return;
      }

      // ==========================================
      // PHÂN HỆ 3: NGHIỆP VỤ MƯỢN MỚI (BORROW)
      // ==========================================
      if (copy.status === "available") {
        if (!currentReader) {
          // Cho phép đưa vào giỏ trước và nhắc thủ thư quét thẻ độc giả
          const newItem: BasketItem = {
            id: `borrow-${copy.qr_code}`,
            actionType: "borrow",
            bookId: copy.book_id,
            bookTitle: copy.book_title,
            copyQr: copy.qr_code,
            coverImage: copy.cover_image,
            location: copy.location
          };
          setBasket(prev => [...prev, newItem]);
          playTone("beep");
          toast.info(
            `📖 Nghiệp vụ: MƯỢN MỚI — Đã thêm cuốn «${copy.book_title}» vào giỏ. Vui lòng quét THẺ ĐỘC GIẢ để hoàn tất cho mượn!`,
            { duration: 5000 }
          );
          setIsProcessingScan(false);
          scanInputRef.current?.focus();
          return;
        }

        if (!currentReader.canBorrow) {
          playTone("error");
          toast.error(`Độc giả không đủ điều kiện mượn: ${currentReader.borrowBlockReason || "Thẻ đang bị hạn chế quyền mượn (quá hạn / tạm ngưng / chờ khắc phục)"}`);
          setIsProcessingScan(false);
          return;
        }

        const currentBorrowCount = (currentReader.activeBorrowCount || 0) + basket.filter(i => i.actionType === "borrow" || i.actionType === "reservation" || i.actionType === "draft").length;
        const maxBooks = currentReader.maxBooksAllowed || 5;

        if (currentBorrowCount >= maxBooks) {
          playTone("error");
          toast.error(`Độc giả đã đạt giới hạn mượn tối đa (${currentBorrowCount}/${maxBooks} cuốn). Cần trả bớt sách trước!`);
          setIsProcessingScan(false);
          return;
        }

        const isDraftBook = currentReader.activeDraft?.items?.some((it: any) => it.book_id === copy.book_id);
        const actionType: "borrow" | "draft" = isDraftBook ? "draft" : "borrow";
        const draftCode = isDraftBook ? currentReader.activeDraft.draft_code : undefined;
        const draftId = isDraftBook ? currentReader.activeDraft.id : undefined;

        const newItem: BasketItem = {
          id: `${actionType}-${copy.qr_code}`,
          actionType: actionType,
          bookId: copy.book_id,
          bookTitle: copy.book_title,
          copyQr: copy.qr_code,
          coverImage: copy.cover_image,
          location: copy.location,
          draftCode,
          draftId,
          borrowerName: currentReader.full_name,
          borrowerCardNumber: currentReader.card_number
        };

        setBasket(prev => [...prev, newItem]);
        playTone("beep");
        toast.success(
          isDraftBook
            ? `⚡ Nghiệp vụ: MƯỢN ONLINE (${draftCode}) — Đã nạp cuốn «${copy.book_title}» cho bạn đọc ${currentReader.full_name}!`
            : `📖 Nghiệp vụ: MƯỢN MỚI — Đã thêm cuốn «${copy.book_title}» cho bạn đọc ${currentReader.full_name}!`
        );
        setIsProcessingScan(false);
        scanInputRef.current?.focus();
        return;
      }

      // Các trạng thái sách khác (hư hỏng, mất, bảo trì...)
      playTone("error");
      toast.error(`Bản sao sách [${copy.qr_code}] đang ở trạng thái "${copy.status}", không thể lưu thông!`);
    } catch (error: any) {
      playTone("error");
      toast.error(error.response?.data?.message || `Không thể nhận diện mã [${code}]`);
    } finally {
      setIsProcessingScan(false);
      scanInputRef.current?.focus();
    }
  };

  const handleRemoveItem = (id: string) => {
    setBasket(prev => prev.filter(item => item.id !== id));
    scanInputRef.current?.focus();
  };

  const handleUpdateReturnCondition = (id: string, returnCondition: "normal" | "damaged" | "lost") => {
    setBasket(prev =>
      prev.map(item =>
        item.id === id
          ? {
              ...item,
              returnCondition,
              conditionNote: returnCondition === "normal" ? "" : item.conditionNote || "",
            }
          : item
      )
    );
  };

  const handleUpdateConditionNote = (id: string, conditionNote: string) => {
    setBasket(prev =>
      prev.map(item => (item.id === id ? { ...item, conditionNote } : item))
    );
  };

  const handleResetDesk = () => {
    setCurrentReader(null);
    setBasket([]);
    setScanInput("");
    scanInputRef.current?.focus();
    toast.info("Đã làm mới quầy giao dịch.");
  };

  // Hoàn tất phiên giao dịch tại quầy (xử lý hàng loạt giỏ giao dịch)
  const handleCompleteSession = async () => {
    if (basket.length === 0) {
      toast.warning("Chưa có ấn phẩm nào trong giỏ giao dịch!");
      return;
    }

    const borrowItems = basket.filter(i => i.actionType === "borrow");
    if (borrowItems.length > 0 && !currentReader) {
      toast.warning("Vui lòng quét Thẻ độc giả trước khi hoàn tất phiên mượn sách!");
      scanInputRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    let successBorrowCount = 0;
    let successReturnCount = 0;
    const errors: string[] = [];

    try {
      let generatedReturnSlip: ReturnSlipData | null = null;

      // 1. Xử lý tất cả sách TRẢ trong 1 phiên thống nhất -> xuất 1 Phiếu trả liên kết mọi Phiếu mượn gốc
      const returnItems = basket.filter(i => i.actionType === "return");
      if (returnItems.length > 0) {
        try {
          const retRes = await api.post("/borrow/return-session", {
            readerCardNumber: currentReader?.card_number,
            items: returnItems.map(item => ({
              bookQrCode: item.copyQr,
              borrowRecordId: item.borrowRecordId,
              condition: item.returnCondition || "normal",
              conditionNote: item.conditionNote || "",
            })),
          });
          successReturnCount = retRes.data?.returnedCount || returnItems.length;
          if (retRes.data?.returnSlip) {
            generatedReturnSlip = retRes.data.returnSlip;
          }
        } catch (err: any) {
          errors.push(`Trả sách tại quầy: ${err.response?.data?.message || "Lỗi xử lý phiên trả"}`);
        }
      }

      // 2. Xử lý bàn giao các sách ĐẶT TRƯỚC
      const resvItems = basket.filter(i => i.actionType === "reservation");
      for (const item of resvItems) {
        try {
          await api.post("/borrow/approve-reservation", {
            reservationId: item.reservationId,
            bookCopyQr: item.copyQr
          });
          successBorrowCount++;
        } catch (err: any) {
          errors.push(`Nhận đặt trước "${item.bookTitle}": ${err.response?.data?.message || "Lỗi xử lý"}`);
        }
      }

      // 2b. Process all DRAFT BORROWS (Phiếu mượn online)
      const draftItems = basket.filter(i => i.actionType === "draft");
      if (draftItems.length > 0) {
        const draftCodes = Array.from(new Set(draftItems.map(i => i.draftCode).filter(Boolean))) as string[];
        for (const dCode of draftCodes) {
          try {
            const copyOverrides: Record<number, string> = {};
            draftItems.filter(i => i.draftCode === dCode && i.copyQr && !i.copyQr.startsWith("PENDING-")).forEach(i => {
              copyOverrides[i.bookId] = i.copyQr;
            });
            const res = await api.post(`/borrow/drafts/${encodeURIComponent(dCode)}/approve`, {
              copyOverrides
            });
            successBorrowCount += (res.data?.booksCount || draftItems.filter(i => i.draftCode === dCode).length);
            if (res.data?.exitPass) {
              setExitPassData(res.data.exitPass);
              setExitPassModalOpen(true);
            }
          } catch (err: any) {
            errors.push(`Duyệt phiếu online ${dCode}: ${err.response?.data?.message || "Lỗi xử lý"}`);
          }
        }
        setPendingDrafts(prev => prev.filter(d => !draftCodes.includes(d.draft_code)));
        await fetchPendingDrafts();
      }

      // 3. Xử lý các sách MƯỢN TRỰC TIẾP tại quầy
      for (const item of borrowItems) {
        try {
          await api.post("/borrow/borrow", {
            readerCardNumber: currentReader?.card_number,
            bookQrCode: item.copyQr
          });
          successBorrowCount++;
        } catch (err: any) {
          errors.push(`Mượn cuốn "${item.bookTitle}": ${err.response?.data?.message || "Lỗi xử lý"}`);
        }
      }

      if (errors.length === 0) {
        playTone("success");
        toast.success(
          generatedReturnSlip
            ? `Giao dịch hoàn tất! (Mượn: ${successBorrowCount} cuốn, Nhận trả: ${successReturnCount} cuốn • Phiếu trả: ${generatedReturnSlip.return_code})`
            : `Giao dịch hoàn tất! (Mượn: ${successBorrowCount} cuốn, Nhận trả: ${successReturnCount} cuốn)`
        );
        handleResetDesk();
        fetchRecentHistory();
        await fetchPendingDrafts();
        if (generatedReturnSlip) {
          setReturnSlipData(generatedReturnSlip);
          setReturnSlipModalOpen(true);
        }
      } else {
        playTone("error");
        toast.error(`Có lỗi xảy ra trong phiên: ${errors.join("; ")}`);
        // Tải lại hồ sơ độc giả nếu vẫn đang chọn độc giả tại quầy
        if (currentReader) {
          loadReaderProfile(currentReader.card_number);
        }
        fetchRecentHistory();
        await fetchPendingDrafts();
      }
    } catch (e: any) {
      playTone("error");
      toast.error("Lỗi kết nối khi gửi yêu cầu xử lý giao dịch");
    } finally {
      setIsSubmitting(false);
    }
  };

  // Các hàm điều khiển camera quét mã QR
  const disableCameraStream = async () => {
    await stopHtml5QrcodeSafely(html5QrCodeRef, "smart-counter-camera");
    setIsCameraRunning(false);
  };

  const handleBatchDraftCopyDecoded = async (decodedText: string) => {
    const cleaned = decodedText.trim();
    if (!cleaned) return;

    // Cooldown 1.8s để tránh quét lặp cùng 1 mã liên tiếp khi giữ sách trước camera
    const now = Date.now();
    if (lastDraftScanRef.current.code === cleaned && now - lastDraftScanRef.current.at < 1800) {
      return;
    }
    lastDraftScanRef.current = { code: cleaned, at: now };

    const draft = targetDraftDataRef.current;
    const items: any[] = draft?.items || [];
    const qrMatch = cleaned.match(/QR-BK-(\d+)-(\d+)/i);

    let matchedItem: any = null;
    if (qrMatch) {
      const scannedBookId = parseInt(qrMatch[1], 10);
      matchedItem = items.find((it) => Number(it.book_id) === scannedBookId);
    }

    if (!matchedItem) {
      playTone("error");
      toast.error(`Mã "${cleaned}" không khớp đầu sách nào trong phiếu mượn này!`);
      return;
    }

    const nextOverrides = {
      ...copyOverridesRef.current,
      [matchedItem.book_id]: cleaned,
    };
    copyOverridesRef.current = nextOverrides;
    setCopyOverrides(nextOverrides);
    playTone("success");

    const verifiedCount = items.filter(
      (it) => Boolean(it.book_copy_id) || Boolean(String(nextOverrides[it.book_id] || "").trim())
    ).length;

    if (verifiedCount >= items.length) {
      toast.success(`Đã quét đủ ${verifiedCount}/${items.length} cuốn sách! Sẵn sàng xác nhận cho mượn.`);
      draftBatchScanModeRef.current = false;
      setDraftBatchScanMode(false);
      await disableCameraStream();
      setCameraOpen(false);
      setDraftApprovalModalOpen(true);
    } else {
      toast.success(
        `Đã quét «${matchedItem.book_title}» (${verifiedCount}/${items.length} cuốn) — Đưa cuốn tiếp theo vào camera!`
      );
    }
  };

  const enableCameraStream = async () => {
    await disableCameraStream();
    setIsCameraRunning(true);
    setTimeout(async () => {
      try {
        const scannerElement = document.getElementById("smart-counter-camera");
        if (!scannerElement) return;

        const scanner = new Html5Qrcode("smart-counter-camera");
        html5QrCodeRef.current = scanner;
        await scanner.start(
          { facingMode: "environment" },
          { fps: 10, qrbox: { width: 250, height: 250 } },
          async (decodedText) => {
            if (draftBatchScanModeRef.current) {
              await handleBatchDraftCopyDecoded(decodedText);
              return;
            }
            await disableCameraStream();
            setCameraOpen(false);
            handleProcessCode(decodedText);
          },
          () => {}
        );
      } catch (err) {
        console.error("Camera error:", err);
        setIsCameraRunning(false);
        toast.error("Không thể bật Camera (hoặc nắp che Camera đang đóng). Bạn có thể bấm 'Tải ảnh QR từ máy'!");
      }
    }, 200);
  };

  const startCamera = async () => {
    setCameraOpen(true);
    await enableCameraStream();
  };

  const stopCamera = async () => {
    await disableCameraStream();
    setCameraOpen(false);
    if (draftBatchScanModeRef.current) {
      draftBatchScanModeRef.current = false;
      setDraftBatchScanMode(false);
      setDraftApprovalModalOpen(true);
    }
  };

  const startDraftBatchCameraScan = async () => {
    lastDraftScanRef.current = { code: "", at: 0 };
    draftBatchScanModeRef.current = true;
    setDraftBatchScanMode(true);
    setDraftApprovalModalOpen(false);
    await startCamera();
  };

  const handleImageFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (event.target.files && event.target.files.length > 0) {
      const file = event.target.files[0];
      const scanner = new Html5Qrcode("smart-counter-temp-file");
      try {
        const decodedText = await scanner.scanFile(file, true);
        if (draftBatchScanModeRef.current) {
          await handleBatchDraftCopyDecoded(decodedText);
        } else {
          await disableCameraStream();
          setCameraOpen(false);
          handleProcessCode(decodedText);
        }
      } catch (err) {
        playTone("error");
        toast.error("Không tìm thấy mã QR hợp lệ trong ảnh vừa chọn");
      } finally {
        try { scanner.clear(); } catch (e) {}
      }
    }
    if (cameraFileInputRef.current) {
      cameraFileInputRef.current.value = "";
    }
  };

  // Calculations
  const borrowCount = basket.filter(i => i.actionType === "borrow" || i.actionType === "reservation" || i.actionType === "draft").length;
  const returnCount = basket.filter(i => i.actionType === "return").length;

  return (
    <div className="space-y-4 max-w-[1600px] mx-auto">
      {/* 1. UNIVERSAL SCANNER COMMAND STRIP */}
      <Card className="border-primary/30 bg-gradient-to-r from-card via-primary/5 to-card shadow-xs">
        <CardContent className="p-3 sm:p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleProcessCode(scanInput);
            }}
            className="flex flex-col xl:flex-row items-center gap-3"
          >
            <div className="relative flex-1 w-full">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-primary">
                <Scan className="h-5 w-5" />
              </div>
              <Input
                ref={scanInputRef}
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                placeholder="Quét mã Thẻ độc giả hoặc Tem gáy sách (cắm súng quét barcode hoặc gõ Enter)... [F2]"
                className="pl-11 pr-24 h-12 text-sm sm:text-base font-medium rounded-xl border-primary/40 focus-visible:ring-primary/30 bg-background shadow-xs"
                disabled={isProcessingScan || isSubmitting}
              />
              <div className="absolute inset-y-0 right-0 pr-2 flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={startCamera}
                  className="h-8 px-2 text-xs font-semibold gap-1 text-muted-foreground hover:text-foreground cursor-pointer"
                  title="Mở camera quét QR"
                >
                  <Camera className="h-4 w-4 text-primary" />
                  <span className="hidden md:inline">Camera</span>
                </Button>
                <kbd className="hidden lg:inline-flex items-center px-2 py-0.5 text-[10px] font-mono text-muted-foreground bg-muted border border-border rounded">
                  F2
                </kbd>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full xl:w-auto">
              <Button
                type="button"
                variant="outline"
                onClick={() => setBookDropModalOpen(true)}
                className={`h-11 sm:h-12 px-3 sm:px-3.5 rounded-xl font-bold gap-1.5 sm:gap-2 text-xs flex-1 xl:flex-none min-w-0 cursor-pointer shadow-xs transition-colors ${
                  dropBoxPendingCount > 0
                    ? "border-amber-400 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 animate-pulse"
                    : "border-border text-muted-foreground hover:bg-muted"
                }`}
                title="Mở hộp thoại kiểm kê & đối soát Hòm trả sách 24/7 ngoài giờ"
              >
                <Inbox className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <span className="truncate">Hòm Trả 24/7 ({dropBoxPendingCount})</span>
              </Button>

              {pendingDrafts.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleOpenPendingDraftsModal}
                  className="h-11 sm:h-12 px-3 sm:px-3.5 rounded-xl font-bold gap-1.5 sm:gap-2 text-xs flex-1 xl:flex-none min-w-0 border-indigo-400 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer shadow-xs animate-pulse"
                  title="Xem hàng đợi độc giả đã gửi phiếu mượn online"
                >
                  <Zap className="h-4 w-4 shrink-0 text-indigo-600" />
                  <span className="truncate">Hàng Đợi Online ({pendingDrafts.length})</span>
                </Button>
              )}

              <Button
                type="submit"
                disabled={!scanInput.trim() || isProcessingScan}
                className="h-11 sm:h-12 px-4 sm:px-6 rounded-xl font-bold gap-2 text-sm flex-1 xl:flex-none xl:w-auto min-w-[110px] shadow-xs cursor-pointer"
              >
                <Zap className="h-4 w-4 shrink-0" />
                <span>Nạp Mã</span>
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* 2. BALANCED 2-COLUMN WORKSPACE (OPTION 2: COMPACT READER + CHECKOUT LEFT | TABBED WORKSPACE RIGHT) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN (4 cols): COMPACT READER PROFILE + SETTLEMENT & COMPLETE */}
        <Card className="lg:col-span-4 border-border shadow-xs flex flex-col">
          <CardHeader className="py-3 px-4 border-b border-border/60 bg-muted/20">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-bold flex items-center gap-2">
                <User className="h-4 w-4 text-primary" />
                <span>Hồ Sơ Độc Giả</span>
              </CardTitle>
              {currentReader && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleResetDesk}
                  className="h-6 text-[11px] px-1.5 text-muted-foreground hover:text-destructive cursor-pointer"
                  title="Đổi bạn đọc khác (Esc)"
                >
                  Đổi [Esc]
                </Button>
              )}
            </div>
          </CardHeader>

          <CardContent className="p-4 space-y-4">
            {currentReader ? (
              <div className="space-y-3">
                {/* Reader Identity */}
                <div className="flex items-center gap-3">
                  <div className="h-11 w-11 rounded-full bg-gradient-to-br from-primary to-emerald-600 text-white flex items-center justify-center text-base font-bold shadow-xs shrink-0">
                    {currentReader.full_name?.split(" ").slice(-1)[0][0] || "U"}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-bold text-sm text-foreground truncate">{currentReader.full_name}</p>
                    <p className="text-xs font-mono text-primary font-semibold">{currentReader.card_number}</p>
                    <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                      <Badge variant="outline" className={`text-[10px] py-0 px-1.5 ${currentReader.status === "active" ? "bg-emerald-500/10 text-emerald-600 border-emerald-500/30" : "bg-destructive/10 text-destructive border-destructive/30"}`}>
                        {currentReader.status === "active" ? "Thẻ hoạt động" : "Bị khóa"}
                      </Badge>
                      <span className="text-[11px] text-muted-foreground truncate">
                        {currentReader.phone || currentReader.email || ""}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Compact Circulation Status Box */}
                <div className="p-3 rounded-xl bg-muted/40 border border-border/60 space-y-2 text-xs">
                  <div className="flex justify-between items-center">
                    <span className="text-muted-foreground">Đang giữ:</span>
                    <span className="font-bold text-foreground">{currentReader.activeBorrowCount || 0} / {currentReader.maxBooksAllowed || 5} cuốn</span>
                  </div>
                  <div className="flex justify-between items-center pt-1.5 border-t border-border/40">
                    <span className="text-muted-foreground">Quyền lưu thông:</span>
                    {currentReader.canBorrow ? (
                      <Badge variant="outline" className="text-[10px] py-0 px-1.5 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 font-semibold">
                        ELIGIBLE • Đủ điều kiện
                      </Badge>
                    ) : (
                      <Badge variant="destructive" className="text-[10px] py-0 px-1.5 font-semibold">
                        {currentReader.circulationStatus?.primaryStatus || "BỊ HẠN CHẾ"}
                      </Badge>
                    )}
                  </div>
                  {((currentReader.overdueLoansCount || 0) > 0 || currentReader.circulationStatus?.isOverdue) && (
                    <div className="pt-2 border-t border-border/60 space-y-0.5">
                      <div className="flex justify-between items-center text-destructive font-semibold">
                        <span>Đang quá hạn:</span>
                        <span>{currentReader.circulationStatus?.overdueCount || currentReader.overdueLoansCount} cuốn</span>
                      </div>
                      <p className="text-[10px] text-muted-foreground">
                        Tạm khóa mượn mới — Nhận trả sách quá hạn để kiểm tra mở khóa.
                      </p>
                    </div>
                  )}
                  {currentReader.circulationStatus?.isSuspended && (
                    <div className="pt-2 border-t border-border/60 space-y-0.5 text-amber-700 dark:text-amber-300">
                      <div className="flex justify-between items-center font-semibold">
                        <span>Tạm ngưng (trả trễ):</span>
                        <span>Còn {currentReader.circulationStatus.suspensionRemainingDays} ngày</span>
                      </div>
                      <p className="text-[10px] text-muted-foreground">
                        Đến hết {currentReader.circulationStatus.suspendedUntilFormatted} (không được mượn mới).
                      </p>
                    </div>
                  )}
                  {currentReader.circulationStatus?.isPendingRemediation && (
                    <div className="pt-2 border-t border-border/60 space-y-0.5 text-orange-700 dark:text-orange-300">
                      <div className="flex justify-between items-center font-semibold">
                        <span>Chờ khắc phục sách:</span>
                        <span>{currentReader.circulationStatus.pendingRemediationCount} biên bản</span>
                      </div>
                      <p className="text-[10px] text-muted-foreground">
                        Mở mục Vi phạm & Kỷ luật mượn để xác nhận khi độc giả khắc phục xong.
                      </p>
                    </div>
                  )}
                </div>

                {/* Compact Quick Alert Chips (Reservations / DropBox Pending) */}
                {((currentReader.readyReservations?.length || 0) > 0 || (currentReader.dropBoxPendingLoans?.length || 0) > 0) && (
                  <div className="flex flex-wrap gap-1.5">
                    {currentReader.readyReservations && currentReader.readyReservations.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setWorkspaceTab("borrowing")}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-primary/10 text-primary border border-primary/25 text-[11px] font-semibold hover:bg-primary/15 cursor-pointer"
                      >
                        <Sparkles className="h-3 w-3" />
                        {currentReader.readyReservations.length} sách đặt trước chờ lấy
                      </button>
                    )}
                    {currentReader.dropBoxPendingLoans && currentReader.dropBoxPendingLoans.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setBookDropModalOpen(true)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[11px] font-semibold hover:bg-amber-500/15 cursor-pointer"
                      >
                        <Inbox className="h-3 w-3" />
                        {currentReader.dropBoxPendingLoans.length} sách chờ kiểm Hòm 24/7
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              basket.some(i => i.actionType === "borrow") ? (
                <div className="py-5 px-3 text-center flex flex-col items-center justify-center space-y-2.5">
                  <div className="h-11 w-11 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-600 flex items-center justify-center animate-bounce">
                    <Scan className="h-5 w-5" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-bold text-amber-800 dark:text-amber-300">
                      Chờ quét Thẻ Độc Giả
                    </p>
                    <p className="text-[11px] text-muted-foreground max-w-[230px] leading-relaxed mx-auto">
                      Đang có <strong>{basket.filter(i => i.actionType === "borrow").length} ấn phẩm MƯỢN MỚI</strong> trong giỏ. Quét thẻ bạn đọc để gắn hồ sơ!
                    </p>
                  </div>
                </div>
              ) : (
                <div className="py-6 text-center text-muted-foreground flex flex-col items-center justify-center space-y-2">
                  <div className="h-10 w-10 rounded-full bg-muted/60 flex items-center justify-center text-muted-foreground">
                    <User className="h-5 w-5" />
                  </div>
                  <p className="text-xs font-medium text-foreground">Chưa có độc giả</p>
                  <p className="text-[11px] text-muted-foreground max-w-[220px]">
                    Quét Thẻ độc giả hoặc Tem gáy sách để tự động nhận diện nghiệp vụ <strong>Mượn / Trả</strong>.
                  </p>
                </div>
              )
            )}

            {/* Integrated Settlement & Confirmation Section */}
            <div className="pt-3.5 border-t border-border/70 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-foreground flex items-center gap-1.5 uppercase tracking-wider">
                  <CreditCard className="h-3.5 w-3.5 text-primary" />
                  Đối Soát &amp; Xác Nhận
                </span>
                {currentReader && (
                  <span className={`text-[11px] font-bold ${currentReader.canBorrow ? "text-emerald-600" : "text-destructive"}`}>
                    {currentReader.canBorrow ? "Đủ điều kiện" : "Hạn chế mượn"}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="p-2.5 rounded-lg bg-emerald-500/8 border border-emerald-500/20 flex items-center justify-between">
                  <span className="text-muted-foreground">Mượn mới:</span>
                  <span className="font-bold text-emerald-700 dark:text-emerald-400 text-sm">{borrowCount}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-amber-500/8 border border-amber-500/20 flex items-center justify-between">
                  <span className="text-muted-foreground">Nhận trả:</span>
                  <span className="font-bold text-amber-700 dark:text-amber-400 text-sm">{returnCount}</span>
                </div>
              </div>

              {returnCount > 0 && (() => {
                const returnItems = basket.filter(i => i.actionType === "return");
                const uniqueSlips = Array.from(new Set(returnItems.map(i => i.borrowSlipCode).filter(Boolean))) as string[];
                const normalCount = returnItems.filter(i => !i.returnCondition || i.returnCondition === "normal").length;
                const damagedCount = returnItems.filter(i => i.returnCondition === "damaged").length;
                const lostCount = returnItems.filter(i => i.returnCondition === "lost").length;

                return (
                  <div className="p-2.5 rounded-lg bg-muted/40 border border-border/60 space-y-1 text-[11px]">
                    <div className="flex justify-between items-center">
                      <span className="text-muted-foreground">Kiểm tra trả ({new Date().toLocaleDateString("vi-VN")}):</span>
                      <span className="font-semibold text-right">
                        {normalCount > 0 ? `${normalCount} tốt` : ""}
                        {damagedCount > 0 ? `${normalCount > 0 ? ", " : ""}${damagedCount} hỏng` : ""}
                        {lostCount > 0 ? `${normalCount + damagedCount > 0 ? ", " : ""}${lostCount} mất` : ""}
                      </span>
                    </div>
                    {uniqueSlips.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {uniqueSlips.map(code => (
                          <code key={code} className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 font-mono text-[10px] font-bold">
                            {code}
                          </code>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              <div className="space-y-2 pt-1">
                {basket.length > 0 ? (
                  <Button
                    onClick={handleCompleteSession}
                    disabled={isSubmitting}
                    className="w-full h-11 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-bold text-sm gap-2 shadow-sm cursor-pointer"
                  >
                    {isSubmitting ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                    <span>HOÀN TẤT PHIÊN [F9]</span>
                  </Button>
                ) : currentReader?.activeDraft ? (
                  currentReader.activeDraft.all_verified ? (
                    <Button
                      disabled={isSubmitting}
                      onClick={() => handleQuickApproveDraft(currentReader.activeDraft.draft_code)}
                      className="w-full h-11 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white font-bold text-sm gap-2 shadow-sm cursor-pointer"
                    >
                      {isSubmitting ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                      <span>Duyệt &amp; Cấp Phiếu Mượn Ngay</span>
                    </Button>
                  ) : (
                    <Button
                      onClick={() => handleOpenDraftByCode(currentReader.activeDraft.draft_code)}
                      className="w-full h-11 rounded-xl bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-700 hover:to-emerald-700 text-white font-bold text-sm gap-2 shadow-sm cursor-pointer"
                    >
                      <QrCode className="h-4 w-4" />
                      <span>Quét Tem Sách &amp; Duyệt Phiếu</span>
                    </Button>
                  )
                ) : (
                  <Button
                    onClick={handleCompleteSession}
                    disabled={true}
                    className="w-full h-11 rounded-xl bg-primary text-primary-foreground font-bold text-sm gap-2 shadow-sm"
                  >
                    <Check className="h-4 w-4" />
                    <span>HOÀN TẤT PHIÊN [F9]</span>
                  </Button>
                )}

                <div className="flex gap-2">
                  {currentReader?.activeDraft && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="flex-1 h-8 text-[11px] gap-1 border-indigo-300 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/30 font-semibold cursor-pointer"
                      onClick={() => handleOpenDraftByCode(currentReader.activeDraft.draft_code)}
                    >
                      <Search className="h-3 w-3" /> Đổi Mã Bản Sao
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleResetDesk}
                    disabled={isSubmitting || (basket.length === 0 && !currentReader)}
                    className="flex-1 h-8 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    Làm mới quầy [Esc]
                  </Button>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* RIGHT COLUMN (8 cols): TABBED WORKSPACE (BASKET & DRAFT | ACTIVE BORROWS | DOCUMENTS & HISTORY) */}
        <Card className="lg:col-span-8 border-border shadow-xs flex flex-col min-h-[460px]">
          <CardHeader className="py-2.5 px-4 border-b border-border/60 bg-muted/20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setWorkspaceTab("basket")}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                    workspaceTab === "basket"
                      ? "bg-primary text-primary-foreground shadow-2xs"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  <span>Giỏ giao dịch &amp; Phiếu nháp</span>
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                    workspaceTab === "basket" ? "bg-white/20 text-white" : "bg-muted-foreground/15 text-foreground"
                  }`}>
                    {basket.length}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setWorkspaceTab("borrowing")}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                    workspaceTab === "borrowing"
                      ? "bg-primary text-primary-foreground shadow-2xs"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  <ArrowRightLeft className="h-3.5 w-3.5" />
                  <span>Sách đang mượn</span>
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                    workspaceTab === "borrowing" ? "bg-white/20 text-white" : "bg-muted-foreground/15 text-foreground"
                  }`}>
                    {currentReader?.activeBorrows?.length || 0}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setWorkspaceTab("documents")}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                    workspaceTab === "documents"
                      ? "bg-primary text-primary-foreground shadow-2xs"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  <span>Lịch sử chứng từ</span>
                  <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                    workspaceTab === "documents" ? "bg-white/20 text-white" : "bg-muted-foreground/15 text-foreground"
                  }`}>
                    {(currentReader?.exitPasses?.length || 0) + (currentReader?.returnSlips?.length || 0)}
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                {workspaceTab === "basket" && basket.length > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setBasket([])}
                    className="h-7 text-xs px-2 text-muted-foreground hover:text-destructive cursor-pointer"
                  >
                    Xóa giỏ
                  </Button>
                )}
                {workspaceTab === "borrowing" && currentReader?.activeBorrows && currentReader.activeBorrows.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      handleReturnAllBorrows();
                      setWorkspaceTab("basket");
                    }}
                    className="h-7 text-xs px-2.5 font-bold border-amber-500/40 text-amber-700 hover:bg-amber-500/10 cursor-pointer"
                  >
                    <ArrowRightLeft className="h-3 w-3 mr-1" />
                    Trả tất cả
                  </Button>
                )}
              </div>
            </div>
          </CardHeader>

          <CardContent className="p-4 flex-1 flex flex-col gap-3">
            {/* TAB 1: BASKET & ACTIVE ONLINE DRAFT */}
            {workspaceTab === "basket" && (
              <>
                {/* Unified Online Draft Banner (shown cleanly at top without duplicating in left column) */}
                {currentReader?.activeDraft && (
                  <div className="p-3.5 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/25 border border-indigo-200 dark:border-indigo-800/50 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5 uppercase tracking-wide">
                          <Zap className="h-3.5 w-3.5" />
                          Phiếu mượn nháp 24h
                        </span>
                        <code className="text-xs font-mono font-bold bg-background text-indigo-700 dark:text-indigo-300 px-2 py-0.5 rounded border border-indigo-200 dark:border-indigo-800">
                          {currentReader.activeDraft.draft_code}
                        </code>
                        <Badge variant="outline" className={`text-[11px] py-0 px-2 ${
                          currentReader.activeDraft.all_verified
                            ? "bg-emerald-50 text-emerald-700 border-emerald-300 font-semibold"
                            : "bg-amber-50 text-amber-700 border-amber-300 font-semibold"
                        }`}>
                          {currentReader.activeDraft.all_verified
                            ? "✓ Đã quét tại kệ"
                            : `Chờ quét tại kệ (${currentReader.activeDraft.verified_count || 0}/${currentReader.activeDraft.items?.length || 0})`}
                        </Badge>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {basket.length === 0 && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs gap-1 border-indigo-300 text-indigo-700 hover:bg-indigo-100/60 font-semibold cursor-pointer"
                            onClick={() => handleLoadDraftToBasket(currentReader.activeDraft)}
                          >
                            <Zap className="h-3 w-3" /> Nạp vào giỏ
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs gap-1 border-indigo-300 text-indigo-700 hover:bg-indigo-100/60 font-semibold cursor-pointer"
                          onClick={() => handleOpenDraftByCode(currentReader.activeDraft.draft_code)}
                        >
                          <Search className="h-3 w-3" /> Kiểm tra / Đổi mã
                        </Button>
                      </div>
                    </div>

                    {basket.length === 0 && currentReader.activeDraft.items?.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        {currentReader.activeDraft.items.map((it: any, idx: number) => (
                          <div key={it.item_id || idx} className="text-xs px-2.5 py-1.5 rounded-lg bg-background border border-indigo-200/60 flex items-center justify-between gap-2">
                            <span className="truncate font-medium text-foreground">{it.book_title}</span>
                            {it.copy_qr_code ? (
                              <Badge className="bg-emerald-600 text-white text-[10px] py-0 px-1.5 font-mono shrink-0">
                                ✓ {it.copy_qr_code}
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="text-amber-700 border-amber-300 text-[10px] py-0 px-1.5 shrink-0">
                                Chưa quét
                              </Badge>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {basket.length === 0 ? (
                  <div className="py-12 px-4 text-center text-muted-foreground flex flex-col items-center justify-center space-y-2.5 flex-1">
                    <div className="h-12 w-12 rounded-full bg-muted/50 flex items-center justify-center text-muted-foreground">
                      <Scan className="h-6 w-6" />
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-foreground">Giỏ giao dịch đang trống</p>
                      <p className="text-xs text-muted-foreground mt-0.5 max-w-sm">
                        Quét tem gáy sách vật lý để mượn/trả ngay, hoặc chuyển sang tab <strong>"Sách đang mượn"</strong> để bấm trả nhanh 1 chạm.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl border border-border/80 divide-y divide-border overflow-hidden">
                    {basket.map((item) => {
                      const actualReturnDateStr = new Date().toLocaleDateString("vi-VN");
                      const resolvedCondition = item.returnCondition || "normal";
                      return (
                        <div key={item.id} className="p-3.5 flex items-start justify-between gap-3 hover:bg-muted/20 transition-colors">
                          <div className="flex items-start gap-3 min-w-0 flex-1">
                            {item.actionType === "borrow" && (
                              <div className="h-9 w-9 rounded-xl bg-emerald-500/15 text-emerald-600 flex items-center justify-center shrink-0 shadow-2xs mt-0.5" title="Nghiệp vụ Mượn mới">
                                <ArrowRightLeft className="h-4 w-4" />
                              </div>
                            )}
                            {item.actionType === "draft" && (
                              <div className="h-9 w-9 rounded-xl bg-indigo-500/15 text-indigo-600 flex items-center justify-center shrink-0 shadow-2xs mt-0.5" title="Nghiệp vụ Mượn online">
                                <Zap className="h-4 w-4" />
                              </div>
                            )}
                            {item.actionType === "return" && (
                              <div className="h-9 w-9 rounded-xl bg-amber-500/15 text-amber-600 flex items-center justify-center shrink-0 shadow-2xs mt-0.5" title="Nghiệp vụ Trả sách tại quầy">
                                <CheckCircle2 className="h-4 w-4" />
                              </div>
                            )}
                            {item.actionType === "reservation" && (
                              <div className="h-9 w-9 rounded-xl bg-purple-500/15 text-purple-600 flex items-center justify-center shrink-0 shadow-2xs mt-0.5" title="Nghiệp vụ Nhận đặt trước">
                                <Sparkles className="h-4 w-4" />
                              </div>
                            )}

                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <p className="font-bold text-xs sm:text-sm text-foreground truncate">{item.bookTitle}</p>
                                <Badge variant="outline" className={`text-[10px] py-0 px-2 shrink-0 font-bold uppercase tracking-wider ${
                                  item.actionType === "borrow" ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40" :
                                  item.actionType === "draft" ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/40" :
                                  item.actionType === "return" ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40" :
                                  "bg-purple-500/15 text-purple-700 border-purple-500/40"
                                }`}>
                                  {item.actionType === "borrow" ? "📖 MƯỢN MỚI" :
                                   item.actionType === "draft" ? "⚡ MƯỢN ONLINE" :
                                   item.actionType === "return" ? "🔄 TRẢ SÁCH" : "✨ ĐẶT TRƯỚC"}
                                </Badge>
                                {item.actionType === "return" && (
                                  <Badge variant="outline" className="text-[10px] py-0 px-1.5 bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/30 dark:text-sky-300 dark:border-sky-800/50 font-semibold shrink-0">
                                    Tại quầy
                                  </Badge>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground font-mono">
                                <span>Mã bản sao: <strong className="text-foreground">{item.copyQr}</strong></span>
                                {(item.borrowerName || currentReader?.full_name) && (
                                  <span className="text-foreground font-sans">
                                    • {item.actionType === "return" ? "Bạn đọc trả:" : "Bạn đọc mượn:"} <strong className="text-primary">{item.borrowerName || currentReader?.full_name}</strong> {item.borrowerCardNumber || currentReader?.card_number ? `(${item.borrowerCardNumber || currentReader?.card_number})` : ""}
                                  </span>
                                )}
                              </div>

                              {item.actionType === "return" && (
                                <>
                                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                    {item.borrowSlipCode && (
                                      <button
                                        type="button"
                                        onClick={() => handleVerifyAndOpenBorrowSlip(item.borrowSlipCode!)}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 font-mono font-bold text-[10px] cursor-pointer transition-colors"
                                        title="Bấm để xem chi tiết Phiếu mượn gốc"
                                      >
                                        <QrCode className="h-3 w-3" />
                                        <span>Phiếu mượn: {item.borrowSlipCode}</span>
                                      </button>
                                    )}
                                    {item.dueDate && (
                                      <span className="text-muted-foreground font-mono">
                                        Hạn: <strong className="text-foreground">{new Date(item.dueDate).toLocaleDateString("vi-VN")}</strong>
                                      </span>
                                    )}
                                    <span className="text-muted-foreground font-mono">
                                      • Ngày trả: <strong className="text-emerald-700 dark:text-emerald-400">{actualReturnDateStr}</strong>
                                    </span>
                                    {item.overdueDays && item.overdueDays > 0 ? (
                                      <span className="text-destructive font-semibold font-sans">
                                        • Quá hạn {item.overdueDays} ngày
                                      </span>
                                    ) : null}
                                  </div>

                                  <div className="pt-1 space-y-1.5">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mr-0.5">
                                        Tình trạng sách:
                                      </span>
                                      {[
                                        { value: "normal" as const, label: "Bình thường", activeClass: "bg-emerald-600 text-white border-emerald-600", idleClass: "border-emerald-300 text-emerald-700 hover:bg-emerald-50" },
                                        { value: "damaged" as const, label: "Hư hỏng", activeClass: "bg-amber-600 text-white border-amber-600", idleClass: "border-amber-300 text-amber-700 hover:bg-amber-50" },
                                        { value: "lost" as const, label: "Mất sách", activeClass: "bg-red-600 text-white border-red-600", idleClass: "border-red-300 text-red-700 hover:bg-red-50" },
                                      ].map(opt => (
                                        <button
                                          key={opt.value}
                                          type="button"
                                          onClick={() => handleUpdateReturnCondition(item.id, opt.value)}
                                          className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold cursor-pointer transition-colors ${
                                            resolvedCondition === opt.value ? opt.activeClass : opt.idleClass
                                          }`}
                                        >
                                          {opt.label}
                                        </button>
                                      ))}
                                    </div>

                                    {(resolvedCondition === "damaged" || resolvedCondition === "lost") && (
                                      <Input
                                        value={item.conditionNote || ""}
                                        onChange={(e) => handleUpdateConditionNote(item.id, e.target.value)}
                                        placeholder={
                                          resolvedCondition === "lost"
                                            ? "Ghi chú lý do mất sách / hướng khắc phục..."
                                            : "Mô tả hiện trạng hư hỏng (rách bìa, ướt trang...)..."
                                        }
                                        className="h-7 text-[11px] bg-background border-amber-400/60"
                                      />
                                    )}
                                  </div>
                                </>
                              )}

                              {item.actionType !== "return" && item.dueDate && (
                                <div className="text-[11px] text-muted-foreground font-mono">
                                  Hạn trả: <strong className="text-foreground">{new Date(item.dueDate).toLocaleDateString("vi-VN")}</strong>
                                </div>
                              )}
                            </div>
                          </div>

                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleRemoveItem(item.id)}
                            className="h-8 w-8 p-0 text-muted-foreground hover:text-destructive shrink-0 cursor-pointer"
                            title="Bỏ ấn phẩm này ra khỏi giỏ"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            {/* TAB 2: ACTIVE BORROWS, READY RESERVATIONS & DROP-BOX PENDING */}
            {workspaceTab === "borrowing" && (
              <div className="space-y-4">
                {!currentReader ? (
                  <div className="py-12 text-center text-xs text-muted-foreground">
                    Vui lòng quét thẻ độc giả để xem danh sách sách đang mượn.
                  </div>
                ) : (
                  <>
                    {currentReader.activeBorrows && currentReader.activeBorrows.length > 0 ? (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                        {currentReader.activeBorrows.map((loan) => {
                          const inBasket = basket.some(b => b.copyQr === loan.qr_code);
                          const isOverdue = (loan.overdue_days || 0) > 0;
                          const loanSlipCode = resolveLoanSlipCode(loan.qr_code, loan.pass_code);
                          return (
                            <div
                              key={loan.id}
                              className={`p-3 rounded-xl border text-xs space-y-1.5 transition-colors ${
                                inBasket
                                  ? "bg-amber-500/10 border-amber-500/30"
                                  : isOverdue
                                  ? "bg-destructive/5 border-destructive/25"
                                  : "bg-card border-border/70"
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <span className="font-bold text-foreground line-clamp-1 flex-1" title={loan.book_title}>
                                  {loan.book_title}
                                </span>
                                {inBasket ? (
                                  <Badge variant="secondary" className="text-[10px] py-0 px-1.5 bg-amber-500/20 text-amber-700 font-semibold shrink-0">
                                    Đã vào giỏ
                                  </Badge>
                                ) : (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                      addLoanToReturnBasket({ ...loan, pass_code: loanSlipCode });
                                      setWorkspaceTab("basket");
                                    }}
                                    className="h-6 text-[10px] px-2 border-amber-500/40 text-amber-700 hover:bg-amber-500/10 font-bold shrink-0 cursor-pointer"
                                  >
                                    Trả sách
                                  </Button>
                                )}
                              </div>
                              <div className="flex items-center justify-between text-[11px] text-muted-foreground font-mono">
                                <span>Mã: {loan.qr_code}</span>
                                {isOverdue ? (
                                  <span className="text-destructive font-semibold">Quá hạn {loan.overdue_days} ngày</span>
                                ) : (
                                  <span>Hạn: {new Date(loan.due_date).toLocaleDateString("vi-VN")}</span>
                                )}
                              </div>
                              {loanSlipCode && (
                                <button
                                  type="button"
                                  onClick={() => handleVerifyAndOpenBorrowSlip(loanSlipCode)}
                                  className="inline-flex items-center gap-1 font-mono font-semibold text-[10px] text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                                >
                                  <QrCode className="h-3 w-3" />
                                  <span>Phiếu gốc: {loanSlipCode}</span>
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="py-10 text-center text-xs text-muted-foreground border border-dashed rounded-xl">
                        Độc giả hiện không giữ cuốn sách nào.
                      </div>
                    )}

                    {/* Ready Reservations */}
                    {currentReader.readyReservations && currentReader.readyReservations.length > 0 && (
                      <div className="space-y-2 pt-2 border-t border-border/60">
                        <p className="text-xs font-bold text-primary flex items-center gap-1.5">
                          <Sparkles className="h-3.5 w-3.5" />
                          Sách đặt trước sẵn sàng nhận ({currentReader.readyReservations.length})
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {currentReader.readyReservations.map(resv => (
                            <div key={resv.reservation_id} className="p-2.5 rounded-lg bg-primary/5 border border-primary/20 text-xs flex items-center justify-between gap-2">
                              <span className="truncate font-semibold">{resv.book_title}</span>
                              <span className="text-[10px] text-muted-foreground font-mono shrink-0">Kệ: {resv.book_location || "A1"}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Drop Box Pending Loans */}
                    {currentReader.dropBoxPendingLoans && currentReader.dropBoxPendingLoans.length > 0 && (
                      <div className="space-y-2 pt-2 border-t border-border/60">
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-bold text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                            <Inbox className="h-3.5 w-3.5" />
                            Đã thả Hòm Trả 24/7 chờ kiểm kê ({currentReader.dropBoxPendingLoans.length})
                          </p>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs px-2.5 border-amber-400 text-amber-700 hover:bg-amber-50 font-bold cursor-pointer"
                            onClick={() => setBookDropModalOpen(true)}
                          >
                            Mở đối soát hòm
                          </Button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {currentReader.dropBoxPendingLoans.map((item: any, idx: number) => (
                            <div key={item.id || idx} className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <p className="truncate font-semibold text-foreground">{item.book_title}</p>
                                <p className="text-[10px] text-muted-foreground font-mono">{item.qr_code}</p>
                              </div>
                              <Badge variant="outline" className="text-[10px] border-amber-500/40 text-amber-700 shrink-0">
                                Chờ kiểm kê
                              </Badge>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* TAB 3: EXIT PASSES, RETURN SLIPS & TRANSACTION HISTORY */}
            {workspaceTab === "documents" && (
              <div className="space-y-4">
                {!currentReader ? (
                  <div className="py-12 text-center text-xs text-muted-foreground">
                    Vui lòng quét thẻ độc giả để tra cứu Phiếu mượn, Phiếu trả và lịch sử giao dịch.
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {/* Phiếu mượn đối soát */}
                      <div className="space-y-2">
                        <p className="text-xs font-bold text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5 uppercase tracking-wider">
                          <QrCode className="h-3.5 w-3.5" />
                          Phiếu mượn đối soát ({currentReader.exitPasses?.length || 0})
                        </p>
                        {currentReader.exitPasses && currentReader.exitPasses.length > 0 ? (
                          <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                            {currentReader.exitPasses.slice(0, 10).map((ep: any) => (
                              <div
                                key={ep.id || ep.pass_code}
                                className="p-2.5 rounded-lg bg-emerald-500/5 border border-emerald-500/25 flex items-center justify-between gap-2 text-xs"
                              >
                                <div className="min-w-0">
                                  <p className="font-mono font-bold text-[11px] text-emerald-700 dark:text-emerald-400 truncate">
                                    {ep.pass_code}
                                  </p>
                                  <p className="text-[10px] text-muted-foreground truncate">
                                    {ep.book_count || ep.items?.length || 1} cuốn • Mượn: {formatViDate(ep.borrowDate || ep.created_at)}
                                  </p>
                                </div>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-6 px-2 text-[10px] font-bold border-emerald-500/40 text-emerald-700 hover:bg-emerald-500/10 shrink-0 cursor-pointer"
                                  onClick={() => {
                                    setExitPassData({
                                      ...ep,
                                      reader_name: ep.reader_name || currentReader.full_name,
                                      card_number: ep.card_number || currentReader.card_number,
                                      reader_phone: ep.reader_phone || currentReader.phone,
                                      reader_status: ep.reader_status || currentReader.status,
                                    });
                                    setExitPassModalOpen(true);
                                  }}
                                >
                                  Xem Phiếu
                                </Button>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-muted-foreground py-4 text-center border border-dashed rounded-lg">Chưa có phiếu mượn nào</p>
                        )}
                      </div>

                      {/* Phiếu trả đối soát */}
                      <div className="space-y-2">
                        <p className="text-xs font-bold text-sky-700 dark:text-sky-400 flex items-center gap-1.5 uppercase tracking-wider">
                          <FileSpreadsheet className="h-3.5 w-3.5" />
                          Phiếu trả đối soát ({currentReader.returnSlips?.length || 0})
                        </p>
                        {currentReader.returnSlips && currentReader.returnSlips.length > 0 ? (
                          <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                            {currentReader.returnSlips.slice(0, 10).map((rs) => (
                              <div
                                key={rs.id || rs.return_code}
                                className="p-2.5 rounded-lg bg-sky-500/5 border border-sky-500/25 flex items-center justify-between gap-2 text-xs"
                              >
                                <div className="min-w-0">
                                  <p className="font-mono font-bold text-[11px] text-sky-700 dark:text-sky-400 truncate">
                                    {rs.return_code}
                                  </p>
                                  <p className="text-[10px] text-muted-foreground truncate">
                                    {rs.book_count || rs.items?.length || 1} cuốn • {rs.return_method === "drop_box" ? "Hòm 24/7" : "Tại quầy"} • {formatViDate(rs.returned_at || rs.created_at)}
                                  </p>
                                </div>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-6 px-2 text-[10px] font-bold border-sky-500/40 text-sky-700 hover:bg-sky-500/10 shrink-0 cursor-pointer"
                                  onClick={() => {
                                    setReturnSlipData({
                                      ...rs,
                                      reader_name: rs.reader_name || currentReader.full_name,
                                      card_number: rs.card_number || currentReader.card_number,
                                      reader_phone: rs.reader_phone || currentReader.phone,
                                      reader_status: rs.reader_status || currentReader.status,
                                    });
                                    setReturnSlipModalOpen(true);
                                  }}
                                >
                                  Xem Phiếu
                                </Button>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-muted-foreground py-4 text-center border border-dashed rounded-lg">Chưa có phiếu trả nào</p>
                        )}
                      </div>
                    </div>

                    {/* Recent History of Reader */}
                    {currentReader.recentHistory && currentReader.recentHistory.length > 0 && (
                      <div className="space-y-2 pt-3 border-t border-border/60">
                        <p className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 uppercase tracking-wider">
                          <Clock className="h-3.5 w-3.5 text-primary" />
                          Lịch sử giao dịch gần đây ({currentReader.recentHistory.length})
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto pr-1">
                          {currentReader.recentHistory.slice(0, 8).map((tx: any) => {
                            const isReturned = tx.status === "returned";
                            const isDropPending = tx.status === "returned_drop_box";
                            return (
                              <div
                                key={`hist-${tx.id}`}
                                className="p-2.5 rounded-lg bg-muted/30 border border-border/70 text-[11px] space-y-1"
                              >
                                <div className="flex items-center justify-between gap-1.5">
                                  <span className="font-semibold text-foreground truncate">{tx.book_title}</span>
                                  <Badge
                                    variant="outline"
                                    className={`text-[9px] px-1.5 py-0 shrink-0 ${
                                      isReturned
                                        ? "bg-sky-50 text-sky-700 border-sky-200"
                                        : isDropPending
                                        ? "bg-amber-50 text-amber-700 border-amber-200"
                                        : "bg-emerald-50 text-emerald-700 border-emerald-200"
                                    }`}
                                  >
                                    {isReturned ? "Đã trả" : isDropPending ? "Chờ kiểm hòm" : "Đang mượn"}
                                  </Badge>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                                  <span>Mượn: {formatViDate(tx.borrow_date)}</span>
                                  {isReturned ? (
                                    <span>• Trả: {formatViDate(tx.return_date)}</span>
                                  ) : (
                                    <span>• Hạn: {formatViDate(tx.due_date)}</span>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                  {tx.pass_code && (
                                    <button
                                      type="button"
                                      onClick={() => handleVerifyAndOpenBorrowSlip(tx.pass_code)}
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 border border-emerald-500/30 font-mono font-bold text-[9px] cursor-pointer"
                                    >
                                      PM: {tx.pass_code}
                                    </button>
                                  )}
                                  {tx.return_slip_code && (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenReturnSlipByCode(tx.return_slip_code)}
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-500/10 hover:bg-sky-500/20 text-sky-700 border border-sky-500/30 font-mono font-bold text-[9px] cursor-pointer"
                                    >
                                      PT: {tx.return_slip_code}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 3. RECENT DESK TRANSACTIONS AUDIT STRIP */}
      <Card className="border-border shadow-2xs">
        <CardHeader className="py-2.5 px-4 bg-muted/10 border-b border-border/40">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-foreground flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 text-muted-foreground" />
              Giao Dịch Gần Nhất Tại Quầy
            </span>
            <Button variant="ghost" size="sm" onClick={fetchRecentHistory} className="h-6 text-[11px] p-1 text-muted-foreground">
              <RefreshCw className="h-3 w-3" />
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableBody>
              {recentTransactions.map((tx) => (
                <TableRow key={tx.id} className="text-xs">
                  <TableCell className="py-2 font-mono text-muted-foreground">{tx.qr_code}</TableCell>
                  <TableCell className="py-2 font-medium text-foreground max-w-[200px] truncate">{tx.book_title}</TableCell>
                  <TableCell className="py-2 text-muted-foreground">{tx.reader_name} ({tx.card_number})</TableCell>
                  <TableCell className="py-2 text-muted-foreground">
                    {new Date(
                      (tx as any).status === "returned" && (tx as any).return_date
                        ? (tx as any).return_date
                        : tx.borrow_date
                    ).toLocaleDateString("vi-VN")}
                  </TableCell>
                  <TableCell className="py-2">
                    {tx.pass_code ? (
                      <button
                        type="button"
                        onClick={() => handleVerifyAndOpenBorrowSlip(tx.pass_code!, tx)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 font-mono font-bold text-[10px] cursor-pointer transition-colors"
                        title="Bấm để mở Phiếu mượn chính thức & đối soát"
                      >
                        <QrCode className="h-3 w-3" />
                        {tx.pass_code}
                      </button>
                    ) : (
                      <span className="text-[10px] text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="py-2 text-right">
                    <Badge variant="outline" className={`text-[10px] ${tx.status === "borrowing" ? "bg-emerald-500/10 text-emerald-600 border-emerald-500/30" : "bg-muted text-muted-foreground"}`}>
                      {tx.status === "borrowing" ? "Đang mượn" : "Đã trả"}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Camera Scanner Modal */}
      <Dialog open={cameraOpen} onOpenChange={(open) => !open && stopCamera()}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <div className="flex items-center justify-between pr-6">
              <DialogTitle className="text-base font-bold flex items-center gap-2">
                <Camera className="h-4 w-4 text-primary" />
                Quét Mã Qua Camera
              </DialogTitle>
              <Badge
                variant="outline"
                className={`text-[10px] font-semibold ${
                  isCameraRunning
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/40"
                    : "bg-slate-200/70 text-slate-600 dark:bg-slate-800 dark:text-slate-400 border-slate-300"
                }`}
              >
                {isCameraRunning ? "● Đang bật Camera" : "○ Đã tắt Camera"}
              </Badge>
            </div>
            <DialogDescription className="text-xs">
              Giơ mã Thẻ độc giả hoặc Tem gáy sách vào giữa khung hình, hoặc tắt camera để tải ảnh mã QR từ máy.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col items-center justify-center p-2">
            <div className="relative w-full h-64 rounded-xl overflow-hidden bg-black flex items-center justify-center border border-border">
              <div
                id="smart-counter-camera"
                className={`w-full h-full ${isCameraRunning ? "block" : "hidden"}`}
              />
              {!isCameraRunning && (
                <div className="flex flex-col items-center justify-center text-center p-6 space-y-3 text-slate-300">
                  <div className="h-12 w-12 rounded-full bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-400">
                    <Camera className="h-6 w-6" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs font-bold text-white">Camera hiện đang tắt</p>
                    <p className="text-[11px] text-slate-400">
                      Bấm nút bên dưới để bật lại Camera hoặc tải ảnh mã QR từ thiết bị.
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    onClick={enableCameraStream}
                    className="gap-1.5 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    <span>Bật Camera</span>
                  </Button>
                </div>
              )}
            </div>

            {/* Live checklist when scanning multiple books continuously for a draft */}
            {draftBatchScanMode && targetDraftData?.items?.length > 0 && (
              <div className="w-full mt-3 p-3 rounded-xl border bg-muted/40 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="text-foreground">Tiến độ quét liên tiếp tem gáy sách:</span>
                  <Badge variant="outline" className="text-[11px] bg-primary/10 text-primary border-primary/30">
                    {
                      targetDraftData.items.filter(
                        (it: any) => Boolean(it.book_copy_id) || Boolean(String(copyOverrides[it.book_id] || "").trim())
                      ).length
                    }
                    /{targetDraftData.items.length} cuốn
                  </Badge>
                </div>
                <div className="space-y-1.5 max-h-32 overflow-y-auto pr-1">
                  {targetDraftData.items.map((it: any, idx: number) => {
                    const scannedCode = copyOverrides[it.book_id] || it.copy_qr_code || "";
                    const done = Boolean(scannedCode) || Boolean(it.book_copy_id);
                    return (
                      <div
                        key={it.item_id || it.id || idx}
                        className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[11px] border ${
                          done
                            ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-200"
                            : "bg-background border-border text-muted-foreground"
                        }`}
                      >
                        <span className="truncate font-medium">
                          {idx + 1}. {it.book_title}
                        </span>
                        <span className="font-mono font-bold shrink-0">
                          {done ? `✓ ${scannedCode || `#${it.book_copy_id}`}` : "Chờ quét..."}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
          <DialogFooter className="flex flex-wrap items-center justify-between sm:justify-between gap-2 w-full">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant={isCameraRunning ? "destructive" : "default"}
                size="sm"
                onClick={isCameraRunning ? disableCameraStream : enableCameraStream}
                className={`gap-1.5 text-xs font-semibold cursor-pointer ${
                  !isCameraRunning ? "bg-emerald-600 hover:bg-emerald-700 text-white" : ""
                }`}
              >
                <Camera className="h-3.5 w-3.5" />
                <span>{isCameraRunning ? "Tắt Camera" : "Bật Camera"}</span>
              </Button>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => cameraFileInputRef.current?.click()}
                className="gap-1.5 text-xs font-semibold border-primary/40 text-primary hover:bg-primary/10 cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Tải ảnh QR từ máy</span>
              </Button>
            </div>
            <input
              type="file"
              ref={cameraFileInputRef}
              accept="image/*"
              className="hidden"
              onChange={handleImageFileUpload}
            />
            <div id="smart-counter-temp-file" className="hidden" />
            <Button variant="outline" size="sm" onClick={stopCamera} className="cursor-pointer">
              Đóng
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Exit Pass Modal for reader security check */}
      <ExitPassModal
        open={exitPassModalOpen}
        onOpenChange={setExitPassModalOpen}
        passData={exitPassData}
      />

      {/* Electronic Return Slip Modal */}
      <ReturnSlipModal
        open={returnSlipModalOpen}
        onOpenChange={setReturnSlipModalOpen}
        slipData={returnSlipData}
        onOpenBorrowSlip={(slipCode) => {
          setReturnSlipModalOpen(false);
          handleVerifyAndOpenBorrowSlip(slipCode);
        }}
      />

      {/* DIALOG: XÁC NHẬN PHIẾU MƯỢN NHÁP -> CHUYỂN SANG PHIẾU MƯỢN CHÍNH THỨC */}
      <Dialog open={draftApprovalModalOpen} onOpenChange={setDraftApprovalModalOpen}>
        <DialogContent className="max-w-3xl max-h-[92vh] overflow-y-auto">
          {targetDraftData && (() => {
            const isReservationDraft =
              String(targetDraftData.draft?.notes || "").toLowerCase().includes("đặt trước") ||
              (Number(targetDraftData.draft?.time_left_hours) || 0) > 24;
            const holdShort = isReservationDraft ? "48h" : "24h";
            const missingCopyCount = (targetDraftData.items || []).filter(
              (it: any) => !it.book_copy_id && !String(copyOverrides[it.book_id] || "").trim()
            ).length;

            return (
            <>
              <DialogHeader>
                <div className="flex items-center gap-2">
                  <Badge className="bg-indigo-600 text-white font-semibold">
                    {isReservationDraft
                      ? "Phiếu Nhận Sách Đặt Trước (Giữ Chỗ 48h)"
                      : "Phiếu Mượn Nháp (Giữ Chỗ 24h)"}
                  </Badge>
                  <code className="px-2 py-0.5 bg-primary/10 text-primary rounded border border-primary/20 font-mono font-bold text-xs">
                    {targetDraftData.draft?.draft_code}
                  </code>
                </div>
                <DialogTitle className="font-display text-lg font-bold mt-1 text-foreground">
                  Xác Nhận Cho Mượn & Chuyển Sang Phiếu Mượn Chính Thức ({targetDraftData.items?.length || 0} cuốn)
                </DialogTitle>
                <DialogDescription className="text-xs">
                  Hệ thống đã tự động khóa giữ riêng 1 suất bản sao trong {holdShort} cho từng cuốn. Khi Thủ thư đối chiếu đúng tem QR sách vật lý và xác nhận cho mượn, phiếu sẽ chuyển thành <strong>Phiếu mượn chính thức</strong>.
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-4 pt-1">
                {/* Visual notice if copies are locked */}
                {(targetDraftData.allVerified || targetDraftData.draft?.all_verified) ? (
                  <div className="p-3 bg-indigo-500/10 border border-indigo-500/30 rounded-xl text-xs text-indigo-900 dark:text-indigo-200 flex items-center gap-2 font-medium">
                    <Sparkles className="h-4 w-4 text-indigo-600 shrink-0" />
                    <span>🔒 <strong>ĐỘC GIẢ ĐÃ QUÉT TEM SÁCH TẠI KỆ ({holdShort}):</strong> Hệ thống đã định danh bản sao cụ thể cho độc giả. Thủ thư đối chiếu đúng mã QR bản sao và bấm xác nhận để chuyển sang <strong>Phiếu mượn chính thức</strong>!</span>
                  </div>
                ) : missingCopyCount > 0 ? (
                  <div className="p-3 bg-amber-500/10 border border-amber-500/35 rounded-xl text-xs text-amber-950 dark:text-amber-200 flex items-start gap-2 font-medium">
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      <strong>Độc giả chưa quét tem sách tại kệ ({missingCopyCount} cuốn):</strong> Để tránh xuất nhầm hoặc mượn sách ảo, Thủ thư <strong>bắt buộc quét/nhập mã QR dán trên cuốn sách vật lý</strong> độc giả cầm ra quầy vào ô <em>Đối soát tem gáy sách</em> bên dưới rồi mới được bấm Xác nhận!
                    </span>
                  </div>
                ) : null}

                {/* Reader Identity & Automatic Eligibility Checks */}
                <div className="p-4 bg-muted/30 border rounded-2xl space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border/60">
                    <div className="flex items-center gap-3">
                      <Avatar className="h-11 w-11 border-2 border-primary/20">
                        <AvatarFallback className="bg-primary text-primary-foreground font-bold">
                          {targetDraftData.reader?.full_name?.charAt(0) || "U"}
                        </AvatarFallback>
                      </Avatar>
                      <div>
                        <h4 className="font-bold text-sm text-foreground">{targetDraftData.reader?.full_name}</h4>
                        <p className="text-xs text-muted-foreground font-mono">
                          Mã thẻ: <strong className="text-primary">{targetDraftData.reader?.card_number}</strong> • Email: {targetDraftData.reader?.email}
                        </p>
                      </div>
                    </div>

                    {(() => {
                      const isDraftExceedingLimit = (targetDraftData.activeBorrowsCount || 0) + (targetDraftData.items?.length || 0) > (targetDraftData.maxBooks || 5);
                      const isBlocked = targetDraftData.eligibility?.canBorrow === false || isDraftExceedingLimit;

                      return (
                        <Badge 
                          variant={!isBlocked ? "outline" : "destructive"}
                          className={`text-xs font-semibold ${!isBlocked ? "bg-emerald-500/10 text-emerald-700 border-emerald-500/30" : ""}`}
                        >
                          {!isBlocked ? "✓ Đủ điều kiện mượn sách" : "⛔ Chặn mượn sách"}
                        </Badge>
                      );
                    })()}
                  </div>

                  {/* 4 Status Badges */}
                  {(() => {
                    const isDraftExceedingLimit = (targetDraftData.activeBorrowsCount || 0) + (targetDraftData.items?.length || 0) > (targetDraftData.maxBooks || 5);
                    const isBlocked = targetDraftData.eligibility?.canBorrow === false || isDraftExceedingLimit;

                    return (
                      <>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                          <div className="p-2.5 bg-background rounded-xl border">
                            <span className="text-[10px] text-muted-foreground block">Tài khoản</span>
                            <strong className="text-emerald-600 font-bold">Hoạt động</strong>
                          </div>
                          <div className="p-2.5 bg-background rounded-xl border">
                            <span className="text-[10px] text-muted-foreground block">Kỷ luật / Khắc phục</span>
                            <strong
                              className={
                                (targetDraftData.eligibility?.pendingRemediationCount || 0) > 0 || targetDraftData.eligibility?.suspendedUntil
                                  ? "text-destructive font-bold"
                                  : "text-emerald-600 font-bold"
                              }
                            >
                              {(targetDraftData.eligibility?.pendingRemediationCount || 0) > 0
                                ? `${targetDraftData.eligibility.pendingRemediationCount} chờ khắc phục`
                                : targetDraftData.eligibility?.suspendedUntil
                                ? `Đình chỉ đến ${new Date(targetDraftData.eligibility.suspendedUntil).toLocaleDateString("vi-VN")}`
                                : "Không vi phạm"}
                            </strong>
                          </div>
                          <div className="p-2.5 bg-background rounded-xl border">
                            <span className="text-[10px] text-muted-foreground block">Sách quá hạn</span>
                            <strong className={(targetDraftData.eligibility?.overdueCount || 0) > 0 ? "text-destructive font-bold" : "text-foreground font-bold"}>
                              {targetDraftData.eligibility?.overdueCount || 0} cuốn
                            </strong>
                          </div>
                          <div className={`p-2.5 rounded-xl border ${isDraftExceedingLimit ? "bg-destructive/10 border-destructive/40 text-destructive" : "bg-background"}`}>
                            <span className="text-[10px] text-muted-foreground block">Hạn mức mượn</span>
                            <strong className={isDraftExceedingLimit ? "text-destructive font-bold" : "text-primary font-bold"}>
                              {targetDraftData.activeBorrowsCount || 0} + {targetDraftData.items?.length || 0} / {targetDraftData.maxBooks || 5} cuốn
                            </strong>
                            {isDraftExceedingLimit && (
                              <span className="block text-[10px] font-bold text-destructive mt-0.5">Vượt tối đa!</span>
                            )}
                          </div>
                        </div>

                        {isBlocked && (
                          <div className="p-3 bg-destructive/10 border border-destructive/30 rounded-xl text-xs text-destructive flex items-start gap-2">
                            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                            <div>
                              <strong className="block font-bold">Không thể phê duyệt phiếu mượn này:</strong>
                              <span>
                                {isDraftExceedingLimit
                                  ? `Vượt quá giới hạn mượn sách! Độc giả hiện đang giữ ${targetDraftData.activeBorrowsCount || 0}/${targetDraftData.maxBooks || 5} cuốn. Phiếu mượn gồm ${targetDraftData.items?.length || 0} cuốn, nếu duyệt sẽ thành ${targetDraftData.activeBorrowsCount + (targetDraftData.items?.length || 0)}/${targetDraftData.maxBooks || 5} cuốn (vượt quá hạn mức tối đa ${targetDraftData.maxBooks || 5} cuốn/độc giả). Độc giả phải trả bớt sách trước khi nhận phiếu này!`
                                  : targetDraftData.eligibility?.borrowBlockReason}
                              </span>
                            </div>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>

                {/* Book Items List & Physical Copy Verification (Đối Soát Tem Gáy Sách) */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-foreground">
                    <span>Danh sách {targetDraftData.items?.length || 0} cuốn sách cần trao:</span>
                    <Button
                      type="button"
                      size="sm"
                      onClick={startDraftBatchCameraScan}
                      className="h-8 px-3 text-xs font-semibold gap-1.5 bg-primary hover:bg-primary/90 text-primary-foreground cursor-pointer shadow-xs"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      Quét Camera liên tiếp ({(targetDraftData.items?.length || 0) - missingCopyCount}/{targetDraftData.items?.length || 0} cuốn)
                    </Button>
                  </div>

                  <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                    {targetDraftData.items?.map((item: any, idx: number) => (
                      <div 
                        key={item.item_id || item.id || idx}
                        className="p-3 bg-card border rounded-xl space-y-2 text-xs shadow-2xs"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="h-6 w-6 rounded-full bg-primary/10 text-primary font-bold text-xs flex items-center justify-center shrink-0">
                              {idx + 1}
                            </span>
                            {item.cover_image ? (
                              <img src={item.cover_image} alt={item.book_title} className="h-10 w-8 object-cover rounded shadow-2xs shrink-0" />
                            ) : (
                              <div className="h-10 w-8 bg-muted rounded flex items-center justify-center text-xs shrink-0">📚</div>
                            )}
                            <div className="min-w-0">
                              <p className="font-bold text-foreground text-sm truncate">{item.book_title}</p>
                              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                                <span>ISBN: {item.isbn || "Chưa cập nhật"}</span>
                                <span>• Kho còn: <strong className="text-emerald-600">{item.available_copies ?? 1} cuốn</strong></span>
                              </div>
                            </div>
                          </div>

                          <div 
                            onClick={() => {
                              setMiniMapTarget({ location: item.location, title: item.book_title, cover: item.cover_image });
                              setMiniMapOpen(true);
                            }}
                            className="flex items-center gap-1 px-2.5 py-1 bg-muted/50 border rounded-lg cursor-pointer hover:border-primary text-[11px] text-foreground font-medium shrink-0"
                            title="Xem sơ đồ vị trí lưu kho"
                          >
                            <MapPin className="h-3 w-3 text-primary" />
                            <span>{item.location || "Phòng 01 - Kệ 01 - Ngăn 01"}</span>
                          </div>
                        </div>

                        {/* Physical verification state or input */}
                        {item.book_copy_id ? (
                          <div className="space-y-2">
                            <div className="flex items-center justify-between p-2 rounded-lg bg-indigo-500/10 border border-indigo-500/30 text-xs">
                              <span className="flex items-center gap-1.5 font-semibold text-indigo-800 dark:text-indigo-200">
                                <CheckCircle2 className="h-4 w-4 text-indigo-600" />
                                Bản sao đang khóa giữ riêng {holdShort} (đã quét tem tại kệ):
                              </span>
                              <Badge className="bg-indigo-600 text-white font-mono text-xs">
                                🔒 {item.copy_qr_code || `Bản sao #${item.book_copy_id}`}
                              </Badge>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-[11px] text-muted-foreground shrink-0">
                                Đổi sang bản sao khác (nếu độc giả cầm cuốn khác):
                              </span>
                              <Input
                                placeholder={`Mặc định giữ bản sao [${item.copy_qr_code || item.book_copy_id}] — hoặc nhập mã QR bản sao khác...`}
                                value={copyOverrides[item.book_id] || ""}
                                onChange={(e) => {
                                  const val = e.target.value.trim();
                                  setCopyOverrides(prev => ({ ...prev, [item.book_id]: val }));
                                }}
                                className="h-7 text-xs font-mono bg-background flex-1"
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 pt-1 border-t border-border/50">
                            <span className="text-[11px] text-muted-foreground shrink-0 flex items-center gap-1 font-medium">
                              <QrCode className="h-3.5 w-3.5 text-primary" /> Đối soát tem gáy sách *:
                            </span>
                            <Input
                              placeholder="Bấm 'Quét Camera liên tiếp' ở trên hoặc nhập tay mã QR (VD: QR-BK-1-1)..."
                              value={copyOverrides[item.book_id] || ""}
                              onChange={(e) => {
                                const val = e.target.value.trim();
                                setCopyOverrides(prev => ({ ...prev, [item.book_id]: val }));
                              }}
                              className={`h-8 text-xs font-mono bg-background flex-1 ${
                                !copyOverrides[item.book_id] ? "border-amber-400 focus-visible:ring-amber-500" : "border-emerald-400"
                              }`}
                            />
                            {copyOverrides[item.book_id] ? (
                              <Badge variant="outline" className="text-[10px] bg-emerald-500/10 text-emerald-700 border-emerald-300 shrink-0">
                                ✓ Đã gán tem
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="text-[10px] bg-amber-500/10 text-amber-700 border-amber-300 shrink-0">
                                ⚠ Chưa quét tem
                              </Badge>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Reader Notes if any */}
                {targetDraftData.draft?.notes && (
                  <div className="p-3 bg-muted/40 rounded-xl border text-xs">
                    <span className="text-muted-foreground font-medium">Ghi chú từ độc giả: </span>
                    <span className="text-foreground italic">“{targetDraftData.draft.notes}”</span>
                  </div>
                )}
              </div>

              <DialogFooter className="pt-3 border-t flex flex-col sm:flex-row items-center justify-between gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setDraftApprovalModalOpen(false)}
                  disabled={isApprovingDraft}
                  className="text-xs w-full sm:w-auto cursor-pointer"
                >
                  Đóng
                </Button>

                {(() => {
                  const isDraftExceedingLimit = (targetDraftData.activeBorrowsCount || 0) + (targetDraftData.items?.length || 0) > (targetDraftData.maxBooks || 5);
                  const isBlocked = isApprovingDraft || targetDraftData.eligibility?.canBorrow === false || isDraftExceedingLimit || missingCopyCount > 0;

                  return (
                    <Button
                      size="sm"
                      onClick={handleConfirmApproveDraft}
                      disabled={isBlocked}
                      className={`font-bold text-xs gap-2 w-full sm:w-auto shadow-md ${
                        isBlocked
                          ? "bg-muted text-muted-foreground cursor-not-allowed opacity-60"
                          : "bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                      }`}
                    >
                      <Zap className="h-4 w-4" />
                      {isApprovingDraft
                        ? "Đang xác nhận Phiếu mượn..."
                        : isDraftExceedingLimit
                        ? `⛔ Không thể duyệt: Vượt hạn mức (${targetDraftData.activeBorrowsCount || 0} + ${targetDraftData.items?.length || 0} / ${targetDraftData.maxBooks || 5} cuốn)`
                        : missingCopyCount > 0
                        ? `⚠ Cần quét tem QR cho ${missingCopyCount} cuốn sách trước khi giao`
                        : `⚡ Xác Nhận Cho Mượn & Chuyển Sang Phiếu Mượn (${targetDraftData.items?.length || 0} cuốn)`}
                    </Button>
                  );
                })()}
              </DialogFooter>
            </>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* DIALOG: HÀNG ĐỢI PHIẾU MƯỢN ONLINE CHỜ TẠI QUẦY */}
      <Dialog open={pendingDraftsModalOpen} onOpenChange={setPendingDraftsModalOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Badge className="bg-indigo-600 text-white font-semibold">Hàng Đợi Trực Tuyến</Badge>
                <DialogTitle className="font-bold text-base">
                  Phiếu Mượn Online Đang Chờ Xuất Kho ({pendingDrafts.length})
                </DialogTitle>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={fetchPendingDrafts}
                disabled={isRefreshingDrafts}
                className="h-7 px-2.5 text-xs font-semibold gap-1.5 text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                title="Lấy dữ liệu mới nhất từ máy chủ"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isRefreshingDrafts ? "animate-spin text-primary" : ""}`} />
                <span>Làm mới</span>
              </Button>
            </div>
            <DialogDescription className="text-xs">
              Độc giả đã lập phiếu mượn online. Bấm "Đối Soát & Duyệt" khi độc giả tới bàn nhận sách.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 py-2">
            {pendingDrafts.length === 0 ? (
              <div className="py-8 text-center text-muted-foreground text-xs">
                Hiện không có phiếu mượn online nào đang chờ tại quầy.
              </div>
            ) : (
              pendingDrafts.map((d: any) => (
                <div key={d.id} className="p-3 rounded-xl border bg-card flex items-center justify-between gap-3 text-xs shadow-2xs hover:border-primary/40 transition-colors">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <code className="font-mono font-bold text-primary">{d.draft_code}</code>
                      <Badge variant="outline" className={`text-[10px] py-0 px-1.5 ${d.all_verified ? "bg-emerald-50 text-emerald-700 border-emerald-300" : "bg-amber-50 text-amber-700 border-amber-300"}`}>
                        {d.all_verified ? "✓ 100% Tự đối soát" : "Chưa đủ mã"}
                      </Badge>
                    </div>
                    <p className="font-semibold text-foreground mt-0.5">{d.reader_name} ({d.card_number})</p>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      Số lượng: <strong>{d.items_count || d.items?.length || 1} cuốn sách</strong> • {(() => {
                        if (!d.expires_at) return `Còn ${d.time_left_hours ?? 24}h`;
                        const diffMs = new Date(d.expires_at).getTime() - Date.now();
                        if (diffMs <= 0) return "Đã hết hạn";
                        const totalMinutes = Math.floor(diffMs / (1000 * 60));
                        const hours = Math.floor(totalMinutes / 60);
                        const minutes = totalMinutes % 60;
                        if (hours > 0) return `Còn ${hours}h ${minutes}p`;
                        return `Còn ${minutes} phút`;
                      })()}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold gap-1.5 shrink-0 cursor-pointer"
                    onClick={() => {
                      setPendingDraftsModalOpen(false);
                      handleOpenDraftByCode(d.draft_code);
                    }}
                  >
                    <Zap className="h-3.5 w-3.5" />
                    <span>Đối Soát & Duyệt</span>
                  </Button>
                </div>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Library Mini Map Modal for shelf locations */}
      <LibraryMiniMapModal
        open={miniMapOpen}
        onOpenChange={setMiniMapOpen}
        location={miniMapTarget.location}
        bookTitle={miniMapTarget.title}
        coverImage={miniMapTarget.cover}
      />

      {/* Book Drop 24/7 Audit Modal */}
      <BookDropAuditModal
        open={bookDropModalOpen}
        onOpenChange={setBookDropModalOpen}
        onSuccess={() => {
          fetchDropBoxCount();
          fetchRecentHistory();
          if (currentReader) {
            loadReaderProfile(currentReader.card_number, false);
          }
        }}
      />
    </div>
  );
}
export default SmartCounter;
