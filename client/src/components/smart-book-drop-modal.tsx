import { useState, useEffect, useRef } from "react";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Inbox, Camera, CheckCircle2, BookOpen, Upload, Image as ImageIcon, Trash2, Bell, Mail, ClipboardCheck,
  AlertTriangle, XCircle, Loader2, Clock, CheckSquare, Square, X, Plus, Eye, ZoomIn,
  ChevronDown, ChevronUp, Check, Sparkles
} from "lucide-react";
import { toast } from "sonner";
import api from "@/services/api";
import { useAuth } from "@/contexts/AuthContext";
import { Html5Qrcode } from "html5-qrcode";
import { stopHtml5QrcodeSafely, forceStopAllCameraStreams } from "@/utils/cameraManager";

const extractNormalizedQr = (rawValue: string): string => {
  let cleaned = (rawValue || "").trim();
  if (cleaned.startsWith("{") && cleaned.endsWith("}")) {
    try {
      const parsed = JSON.parse(cleaned);
      cleaned = String(parsed.bookQrCode || parsed.qrCode || parsed.copyQr || parsed.code || cleaned).trim();
    } catch {}
  }
  return cleaned;
};

export interface SelectedDropBook {
  qr_code: string;
  book_title: string;
  due_date?: string;
  location?: string;
  borrow_record_id?: number | string;
}

interface SmartBookDropModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: () => void;
  myBorrowingBooks?: any[];
}

export function SmartBookDropModal({ open, onOpenChange, onSuccess, myBorrowingBooks = [] }: SmartBookDropModalProps) {
  const { user } = useAuth();
  const [selectedBooks, setSelectedBooks] = useState<SelectedDropBook[]>([]);
  const [bookQrInput, setBookQrInput] = useState("");
  const [note, setNote] = useState("");
  const [proofImages, setProofImages] = useState<string[]>([]);
  const [previewZoomImage, setPreviewZoomImage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [isProofCameraActive, setIsProofCameraActive] = useState(false);
  const [receiptData, setReceiptData] = useState<any | null>(null);
  const [showSelectedDetails, setShowSelectedDetails] = useState(false);

  // Xem trước thông tin bản sao sách và kiểm tra hợp lệ trực tiếp
  const [checkingCopy, setCheckingCopy] = useState(false);
  const [copyPreview, setCopyPreview] = useState<any | null>(null);
  const [copyLookupError, setCopyLookupError] = useState<string | null>(null);
  const html5QrCodeRef = useRef<Html5Qrcode | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const proofFileInputRef = useRef<HTMLInputElement>(null);
  const proofVideoRef = useRef<HTMLVideoElement | null>(null);
  const proofStreamRef = useRef<MediaStream | null>(null);

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (event.target.files && event.target.files.length > 0) {
      const file = event.target.files[0];
      const scanner = new Html5Qrcode("dropbox-qr-file-temp");
      try {
        const decodedText = await scanner.scanFile(file, true);
        setBookQrInput(decodedText.trim());
        toast.success(`Đã nhận diện mã QR: ${decodedText.trim()}`);
      } catch (err) {
        toast.error("Không tìm thấy mã QR hợp lệ trong ảnh này");
      } finally {
        try { scanner.clear(); } catch (e) {}
      }
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const stopProofCamera = () => {
    if (proofStreamRef.current) {
      proofStreamRef.current.getTracks().forEach(track => track.stop());
      proofStreamRef.current = null;
    }
    forceStopAllCameraStreams();
    setIsProofCameraActive(false);
  };

  const startProofCamera = async () => {
    try {
      await stopCamera();
      setIsProofCameraActive(true);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 960 }, height: { ideal: 720 } }
      });
      proofStreamRef.current = stream;
      setTimeout(() => {
        if (proofVideoRef.current) {
          proofVideoRef.current.srcObject = stream;
          proofVideoRef.current.play().catch(() => {});
        }
      }, 100);
    } catch (e) {
      setIsProofCameraActive(false);
      toast.error("Không thể mở Camera chụp ảnh. Vui lòng chọn 'Tải ảnh minh chứng' từ thiết bị!");
    }
  };

  const normalizedQr = extractNormalizedQr(bookQrInput);
  const isReaderRole = user?.role === "reader";
  const matchedBorrowedBook = myBorrowingBooks.find(
    (b: any) => String(b.qr_code || "").trim().toUpperCase() === normalizedQr.toUpperCase()
  );
  const ownQrList = myBorrowingBooks.map((b: any) => b.qr_code).filter(Boolean);

  // Tự động tra cứu thông tin bản sao ngay khi nhập mã QR
  useEffect(() => {
    if (!normalizedQr) {
      setCheckingCopy(false);
      setCopyPreview(null);
      setCopyLookupError(null);
      return;
    }

    let cancelled = false;
    setCopyPreview(null);
    setCopyLookupError(null);
    setCheckingCopy(true);

    const timer = setTimeout(async () => {
      try {
        const res = await api.get(`/borrow/check-copy/${encodeURIComponent(normalizedQr)}`);
        if (!cancelled) {
          setCopyPreview(res.data);
          setCopyLookupError(null);
        }
      } catch (e: any) {
        if (!cancelled) {
          setCopyPreview(null);
          setCopyLookupError(
            e?.response?.data?.message || `Không thể xác minh mã QR [${normalizedQr}] trong hệ thống thư viện.`
          );
        }
      } finally {
        if (!cancelled) {
          setCheckingCopy(false);
        }
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [normalizedQr]);

  const apiEligibility = copyPreview?.drop_box_eligibility;
  const isCopyEligible = Boolean(
    copyPreview &&
      !checkingCopy &&
      !copyLookupError &&
      (typeof apiEligibility?.eligible === "boolean" ? apiEligibility.eligible : Boolean(copyPreview.is_already_borrowed && !copyPreview.is_drop_box_pending)) &&
      (!isReaderRole || myBorrowingBooks.length === 0 || Boolean(matchedBorrowedBook))
  );

  const isAlreadyPendingInDropBox = Boolean(
    apiEligibility?.reason_code === "ALREADY_IN_DROP_BOX" || copyPreview?.is_drop_box_pending
  );

  const invalidCopyReason = (() => {
    if (copyLookupError) return copyLookupError;
    if (!copyPreview || isCopyEligible) return null;
    if (apiEligibility?.reason && apiEligibility?.eligible === false) {
      return apiEligibility.reason;
    }
    if (isReaderRole && myBorrowingBooks.length > 0 && !matchedBorrowedBook) {
      return `Mã bản sao [${copyPreview.qr_code || normalizedQr}] không khớp với sách bạn đang mượn (${ownQrList.join(", ")}).`;
    }
    return `Mã bản sao [${copyPreview.qr_code || normalizedQr}] hiện không hợp lệ để ghi nhận trả qua Hòm 24/7.`;
  })();

  const suggestedCorrectQr: string | null = (() => {
    if (!isReaderRole || isCopyEligible) return null;
    if (apiEligibility?.same_book_qr_code) return apiEligibility.same_book_qr_code;
    if (copyPreview?.book_id) {
      const sameTitleBorrow = myBorrowingBooks.find((b: any) => {
        const bBookId = b.book_id ?? b.book_real_id;
        if (bBookId !== undefined && Number(bBookId) === Number(copyPreview.book_id)) return true;
        return String(b.book_title || "").trim().toLowerCase() === String(copyPreview.book_title || "").trim().toLowerCase();
      });
      if (sameTitleBorrow?.qr_code) return sameTitleBorrow.qr_code;
    }
    if (myBorrowingBooks.length === 1 && myBorrowingBooks[0]?.qr_code) {
      return myBorrowingBooks[0].qr_code;
    }
    return null;
  })();

  // Các hàm hỗ trợ chọn nhiều cuốn sách cùng lúc
  const toggleBookSelection = (b: any) => {
    const qr = String(b.qr_code || "").trim();
    if (!qr) return;

    setSelectedBooks((prev) => {
      const exists = prev.some((item) => item.qr_code.toUpperCase() === qr.toUpperCase());
      if (exists) {
        return prev.filter((item) => item.qr_code.toUpperCase() !== qr.toUpperCase());
      } else {
        return [
          ...prev,
          {
            qr_code: qr,
            book_title: b.book_title || b.title || "Ấn phẩm thư viện",
            due_date: b.due_date,
            location: b.location,
            borrow_record_id: b.id,
          },
        ];
      }
    });
  };

  const isAllSelected =
    myBorrowingBooks.length > 0 &&
    selectedBooks.length >= myBorrowingBooks.length &&
    myBorrowingBooks.every((b) =>
      selectedBooks.some((sb) => sb.qr_code.toUpperCase() === String(b.qr_code || "").trim().toUpperCase())
    );

  const handleToggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedBooks([]);
    } else {
      const all: SelectedDropBook[] = myBorrowingBooks
        .map((b) => ({
          qr_code: String(b.qr_code || "").trim(),
          book_title: b.book_title || b.title || "Ấn phẩm thư viện",
          due_date: b.due_date,
          location: b.location,
          borrow_record_id: b.id,
        }))
        .filter((item) => Boolean(item.qr_code));
      setSelectedBooks(all);
    }
  };

  const handleAddPreviewToSelected = () => {
    if (!copyPreview || !normalizedQr || !isCopyEligible) return;
    const qr = normalizedQr.toUpperCase();
    const alreadyAdded = selectedBooks.some((item) => item.qr_code.toUpperCase() === qr);
    if (alreadyAdded) {
      toast.info("Cuốn sách này đã có trong danh sách chọn trả.");
      return;
    }
    setSelectedBooks((prev) => [
      ...prev,
      {
        qr_code: copyPreview.qr_code || normalizedQr,
        book_title: copyPreview.book_title || copyPreview.title || "Ấn phẩm thư viện",
        due_date: matchedBorrowedBook?.due_date || copyPreview.due_date,
        location: copyPreview.location,
        borrow_record_id: copyPreview.active_borrow_id || matchedBorrowedBook?.id,
      },
    ]);
    toast.success(`Đã thêm "${copyPreview.book_title || copyPreview.title}" vào danh sách trả!`);
    setBookQrInput("");
    setCopyPreview(null);
  };

  const effectiveSelectedQrs = Array.from(
    new Set([
      ...selectedBooks.map((b) => b.qr_code),
      ...(selectedBooks.length === 0 && isCopyEligible && normalizedQr ? [normalizedQr] : []),
    ])
  );

  const captureProofFromCamera = () => {
    if (!proofVideoRef.current) return;
    const video = proofVideoRef.current;
    const canvas = document.createElement("canvas");
    const w = video.videoWidth || 800;
    const h = video.videoHeight || 600;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.drawImage(video, 0, 0, w, h);
      ctx.fillStyle = "rgba(15, 23, 42, 0.75)";
      ctx.fillRect(0, h - 44, w, 44);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 14px monospace";
      const qrs = effectiveSelectedQrs;
      const photoNum = proofImages.length + 1;
      const stampText = qrs.length > 1
        ? `HÒM TRẢ 24/7 • [ẢNH #${photoNum}] • ${qrs.length} CUỐN • ${new Date().toLocaleString("vi-VN")}`
        : `HÒM TRẢ 24/7 • [ẢNH #${photoNum}] • MÃ: ${qrs[0] || bookQrInput.trim() || "CHƯA CHỌN"} • ${new Date().toLocaleString("vi-VN")}`;
      ctx.fillText(stampText, 14, h - 16);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
      setProofImages((prev) => [...prev, dataUrl]);
      toast.success(`Đã chụp ảnh minh chứng #${photoNum}!`);
    }
  };

  const handleProofFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (event.target.files && event.target.files.length > 0) {
      const files = Array.from(event.target.files);
      const imageFiles = files.filter((f) => f.type.startsWith("image/"));
      if (imageFiles.length === 0) {
        toast.error("Vui lòng chọn tệp hình ảnh hợp lệ (JPG, PNG, WEBP)");
        return;
      }

      let loadedCount = 0;
      const newImages: string[] = [];

      imageFiles.forEach((file) => {
        const reader = new FileReader();
        reader.onload = (ev) => {
          const img = new Image();
          img.onload = () => {
            const canvas = document.createElement("canvas");
            const maxW = 900;
            const scale = img.width > maxW ? maxW / img.width : 1;
            const w = Math.round(img.width * scale);
            const h = Math.round(img.height * scale);
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d");
            if (ctx) {
              ctx.drawImage(img, 0, 0, w, h);
              const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
              newImages.push(dataUrl);
            }
            loadedCount++;
            if (loadedCount === imageFiles.length) {
              setProofImages((prev) => [...prev, ...newImages]);
              toast.success(`Đã tải lên ${newImages.length} ảnh minh chứng!`);
            }
          };
          img.src = ev.target?.result as string;
        };
        reader.readAsDataURL(file);
      });
    }
    if (proofFileInputRef.current) {
      proofFileInputRef.current.value = "";
    }
  };

  useEffect(() => {
    if (open) {
      setReceiptData(null);
      setBookQrInput("");
      setCopyPreview(null);
      setCopyLookupError(null);
      setNote("");
      setProofImages([]);
      setSelectedBooks([]);
      setPreviewZoomImage(null);
      setShowSelectedDetails(false);
    } else {
      stopCamera();
      stopProofCamera();
    }
  }, [open]);

  const handleSubmitDrop = async () => {
    if (effectiveSelectedQrs.length === 0) {
      toast.error("Vui lòng chọn hoặc quét ít nhất một cuốn sách cần trả");
      return;
    }
    if (checkingCopy) {
      toast.info("Hệ thống đang kiểm tra mã QR bản sao, vui lòng chờ giây lát...");
      return;
    }
    if (selectedBooks.length === 0 && !isCopyEligible) {
      toast.error(invalidCopyReason || "Mã QR sách không hợp lệ để ghi nhận trả qua Hòm 24/7");
      return;
    }
    if (proofImages.length === 0) {
      toast.error("Bắt buộc phải có ảnh minh chứng! Vui lòng chụp hoặc tải ít nhất 1 ảnh tại Hòm trả 24/7.");
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await api.post("/borrow/drop-box-return", {
        bookQrCodes: effectiveSelectedQrs,
        bookQrCode: effectiveSelectedQrs[0],
        proofImages: proofImages,
        proofImage: proofImages[0],
        note:
          note.trim() ||
          (effectiveSelectedQrs.length > 1
            ? `Độc giả gửi chùm ${effectiveSelectedQrs.length} cuốn vào hòm trả ngoài giờ (Có ${proofImages.length} ảnh minh chứng)`
            : `Độc giả gửi sách vào hòm trả ngoài giờ (Có ${proofImages.length} ảnh minh chứng)`),
      });

      setReceiptData(res.data.data);
      toast.success(res.data.message || "Đã ghi nhận trả sách ngoài giờ thành công!");
      if (onSuccess) onSuccess();
    } catch (error: any) {
      const msg = error.response?.data?.message || "Lỗi khi ghi nhận trả sách ngoài giờ";
      toast.error(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const startCamera = async () => {
    await stopCamera();
    stopProofCamera();
    setIsCameraActive(true);
    setTimeout(async () => {
      try {
        const el = document.getElementById("dropbox-qr-scanner-box");
        if (!el) return;
        const html5QrCode = new Html5Qrcode("dropbox-qr-scanner-box");
        html5QrCodeRef.current = html5QrCode;

        await html5QrCode.start(
          { facingMode: "environment" },
          { fps: 10, qrbox: { width: 250, height: 250 } },
          (decodedText) => {
            stopCamera();
            setBookQrInput(decodedText);
            toast.success("Đã nhận diện mã bản sao sách!");
          },
          () => {}
        );
      } catch (e) {
        console.error("Camera error:", e);
        setIsCameraActive(false);
        toast.error("Không thể khởi động Camera. Bạn có thể bấm 'Tải ảnh' mã QR!");
      }
    }, 150);
  };

  const stopCamera = async () => {
    await stopHtml5QrcodeSafely(html5QrCodeRef, "dropbox-qr-scanner-box");
    forceStopAllCameraStreams();
    setIsCameraActive(false);
  };

  // Hàm xử lý danh sách ảnh minh chứng biên nhận trả sách
  const receiptProofList: string[] = (() => {
    if (!receiptData) return [];
    if (Array.isArray(receiptData.proofImages) && receiptData.proofImages.length > 0) {
      return receiptData.proofImages;
    }
    if (receiptData.proofImage) {
      const str = String(receiptData.proofImage).trim();
      if (str.startsWith("[") && str.endsWith("]")) {
        try {
          const parsed = JSON.parse(str);
          if (Array.isArray(parsed)) return parsed.filter(Boolean);
        } catch {}
      }
      return [str];
    }
    return [];
  })();

  // Các chỉ báo hoàn thành từng bước (Stepper)
  const step1Done = effectiveSelectedQrs.length > 0 && (selectedBooks.length > 0 || isCopyEligible);
  const step2Done = proofImages.length > 0;
  const isFormValid = step1Done && step2Done && !checkingCopy && !isSubmitting;

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-[720px] w-[95vw] sm:w-full p-0 overflow-hidden rounded-2xl shadow-2xl border border-sky-500/30 max-h-[88vh] flex flex-col bg-background">
          
          {/* ======================================================== */}
          {/* PHẦN A: HEADER PASTEL ẤM ĐỒNG BỘ PHONG CÁCH THƯ VIỆN      */}
          {/* ======================================================== */}
          <div className="bg-gradient-to-r from-[#FDF6EC] via-[#FBF0E0] to-[#F5E4CC] dark:from-amber-950/50 dark:via-stone-900 dark:to-amber-950/40 px-4 py-3 sm:px-5 sm:py-3.5 text-stone-900 dark:text-amber-50 relative shrink-0 border-b border-amber-200/80 dark:border-amber-800/40">
            <div className="flex items-center justify-between gap-3 pr-6">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-9 w-9 rounded-xl bg-amber-600/15 flex items-center justify-center shrink-0 border border-amber-500/25 shadow-2xs">
                  <Inbox className="w-4.5 h-4.5 text-amber-800 dark:text-amber-300" />
                </div>
                <div className="min-w-0">
                  <DialogTitle className="text-base sm:text-lg font-extrabold text-stone-900 dark:text-amber-50 tracking-tight truncate">
                    Ghi Nhận Trả Sách Ngoài Giờ
                  </DialogTitle>
                  <DialogDescription className="text-stone-600 dark:text-amber-200/75 text-[11px] truncate mt-0.5">
                    Hòm trả ngoại tuyến 24/7 • Ghi nhận mốc giờ gửi tạm tính để đối soát
                  </DialogDescription>
                </div>
              </div>

              <div className="shrink-0 hidden xs:block">
                <Badge variant="outline" className="bg-white/75 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 border-amber-300/80 text-[10px] font-semibold">
                  24/7 Self-Service
                </Badge>
              </div>
            </div>

            {/* Stepper: 3 bước tiến trình thông minh */}
            {!receiptData && (
              <div className="grid grid-cols-3 gap-1.5 sm:gap-2 mt-2.5 pt-2.5 border-t border-amber-200/70 dark:border-amber-800/40 text-[11px]">
                {/* Bước 1 */}
                <div className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg transition-all border ${
                  step1Done
                    ? "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-200 dark:border-emerald-800"
                    : "bg-white/80 text-stone-700 border-amber-200/70 dark:bg-stone-800/70 dark:text-stone-200 dark:border-stone-700"
                }`}>
                  <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${
                    step1Done ? "bg-emerald-600 text-white" : "bg-amber-700/15 text-amber-900 dark:text-amber-200"
                  }`}>
                    {step1Done ? "✓" : "1"}
                  </span>
                  <span className="font-semibold truncate">1. Chọn sách</span>
                  {step1Done && (
                    <span className="text-[10px] opacity-90 hidden sm:inline font-mono">
                      ({effectiveSelectedQrs.length})
                    </span>
                  )}
                </div>

                {/* Bước 2 */}
                <div className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg transition-all border ${
                  step2Done
                    ? "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-200 dark:border-emerald-800"
                    : step1Done
                    ? "bg-amber-100/90 text-amber-900 border-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-700"
                    : "bg-white/60 text-stone-500 border-amber-200/50 dark:bg-stone-800/40 dark:text-stone-400 dark:border-stone-800"
                }`}>
                  <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${
                    step2Done ? "bg-emerald-600 text-white" : "bg-amber-700/15 text-amber-900 dark:text-amber-200"
                  }`}>
                    {step2Done ? "✓" : "2"}
                  </span>
                  <span className="font-semibold truncate">2. Ảnh minh chứng</span>
                  {step2Done && (
                    <span className="text-[10px] opacity-90 hidden sm:inline font-mono">
                      ({proofImages.length})
                    </span>
                  )}
                </div>

                {/* Bước 3 */}
                <div className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg transition-all border ${
                  isFormValid
                    ? "bg-amber-100/90 text-amber-900 border-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-700"
                    : "bg-white/60 text-stone-500 border-amber-200/50 dark:bg-stone-800/40 dark:text-stone-400 dark:border-stone-800"
                }`}>
                  <span className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${
                    isFormValid ? "bg-amber-700 text-white" : "bg-amber-700/15 text-amber-900/70 dark:text-amber-200/70"
                  }`}>
                    3
                  </span>
                  <span className="font-semibold truncate">3. Xác nhận</span>
                </div>
              </div>
            )}
          </div>

          {/* ======================================================== */}
          {/* PHẦN B: NỘI DUNG CHÍNH (CUỘN RIÊNG BIỆT)                  */}
          {/* ======================================================== */}
          <div className="p-3.5 sm:p-5 space-y-4 overflow-y-auto flex-1">
            {/* TH 1: ĐÃ GHI NHẬN THÀNH CÔNG -> HIỂN THỊ BIÊN LAI ĐIỆN TỬ */}
            {receiptData ? (
              <div className="space-y-4 py-1 animate-in zoom-in-95">
                <div className="p-4 sm:p-5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-500/40 text-center space-y-2 shadow-xs">
                  <div className="w-12 h-12 rounded-full bg-emerald-600 text-white flex items-center justify-center mx-auto shadow-sm">
                    <CheckCircle2 className="w-7 h-7" />
                  </div>
                  <h3 className="text-base sm:text-lg font-black text-emerald-950 dark:text-emerald-200">
                    {receiptData.count && receiptData.count > 1
                      ? `Đã Ghi Nhận Thành Công ${receiptData.count} Cuốn Sách Vào Hòm!`
                      : "Ghi Nhận Gửi Sách Vào Hòm Thành Công!"}
                  </h3>
                  <p className="text-xs text-emerald-800 dark:text-emerald-300 font-medium max-w-md mx-auto">
                    Thời gian gửi đã được ghi nhận tạm tính và sẽ là căn cứ tính ngày hoàn trả khi Thủ thư tìm thấy và xác nhận sách trong hòm.
                  </p>
                </div>

                {/* Lưu ý hạn ngạch mượn (Khai báo != Đã trả sách) */}
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                  <div className="space-y-0.5">
                    <p className="font-semibold">Quy định về Hạn ngạch mượn sách (Khai báo ≠ Đã trả sách):</p>
                    <p className="text-[11px] text-amber-700 dark:text-amber-300/90 leading-relaxed">
                      Để bảo đảm tính an toàn của kho sách, hạn ngạch mượn của bạn sẽ được giải phóng ngay khi Thủ thư hoàn tất kiểm đếm và tiếp nhận sách thực tế từ hòm trả.
                    </p>
                  </div>
                </div>

                {/* Chi tiết biên lai sách gửi */}
                <div className="p-3.5 sm:p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-border text-xs space-y-3">
                  <div className="flex justify-between items-center border-b pb-2">
                    <span className="text-muted-foreground font-semibold">Số lượng ấn phẩm:</span>
                    <Badge className="bg-emerald-600 text-white font-bold">
                      {receiptData.items?.length || receiptData.count || 1} cuốn sách
                    </Badge>
                  </div>

                  {receiptData.items && receiptData.items.length > 0 ? (
                    <div className="space-y-2 border-b pb-2.5">
                      <span className="text-muted-foreground font-semibold block">Danh sách sách trong hòm trả:</span>
                      <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                        {receiptData.items.map((it: any, idx: number) => (
                          <div key={idx} className="p-2 rounded-lg bg-background border border-border flex items-center justify-between shadow-2xs">
                            <div className="min-w-0 flex-1">
                              <p className="font-bold text-foreground truncate">{it.bookTitle}</p>
                              <p className="text-[10px] text-muted-foreground font-mono">
                                Mã: {it.copyQr} {it.overdueDays > 0 ? `• Quá hạn ${it.overdueDays} ngày (tạm tính lúc gửi)` : "• Đúng hạn"}
                              </p>
                            </div>
                            <Badge variant="outline" className="text-emerald-700 border-emerald-300 bg-emerald-50 text-[10px] shrink-0 ml-2">
                              ✓ Đã ghi nhận
                            </Badge>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1.5 border-b pb-2">
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Tên ấn phẩm:</span>
                        <span className="font-bold text-foreground truncate max-w-[280px]">{receiptData.bookTitle}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-muted-foreground">Mã bản sao (QR):</span>
                        <span className="font-mono font-bold text-sky-700 dark:text-sky-400">{receiptData.copyQr}</span>
                      </div>
                    </div>
                  )}

                  <div className="flex justify-between border-b pb-2">
                    <span className="text-muted-foreground">Thời điểm ghi nhận:</span>
                    <span className="font-bold text-foreground">
                      {new Date(receiptData.droppedAt).toLocaleString("vi-VN")}
                    </span>
                  </div>

                  <div className="flex justify-between items-center">
                    <span className="text-muted-foreground">Trạng thái đối soát:</span>
                    <Badge variant="outline" className="text-amber-700 border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:text-amber-300 text-[10px]">
                      Chờ Thủ thư kiểm đếm & xác nhận nhập kho
                    </Badge>
                  </div>

                  {/* Ảnh minh chứng đã đính kèm */}
                  {receiptProofList.length > 0 && (
                    <div className="pt-2 border-t space-y-2">
                      <span className="text-muted-foreground font-semibold block">
                        Ảnh minh chứng đã lưu ({receiptProofList.length} ảnh):
                      </span>
                      <div className="grid grid-cols-3 gap-2">
                        {receiptProofList.map((imgUrl, pIdx) => (
                          <div
                            key={pIdx}
                            onClick={() => setPreviewZoomImage(imgUrl)}
                            className="group relative rounded-lg overflow-hidden border border-emerald-300 bg-slate-900 aspect-video cursor-pointer"
                          >
                            <img
                              src={imgUrl}
                              alt={`Ảnh minh chứng #${pIdx + 1}`}
                              className="w-full h-full object-cover group-hover:opacity-90 transition-opacity"
                            />
                            <div className="absolute top-1 left-1 bg-black/60 text-white text-[9px] font-mono px-1 py-0.5 rounded">
                              #{pIdx + 1}
                            </div>
                            <div className="absolute inset-0 bg-black/20 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                              <ZoomIn className="w-4 h-4 text-white" />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Hướng dẫn đối soát 3 kênh */}
                <div className="p-3 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800 text-xs text-sky-950 dark:text-sky-200 space-y-1.5">
                  <p className="font-bold text-sky-900 dark:text-sky-100 flex items-center gap-1.5 text-[11px]">
                    <ClipboardCheck className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
                    Khi nào sách được chính thức hoàn tất thủ tục trả?
                  </p>
                  <p className="text-[11px] leading-relaxed text-sky-900/90 dark:text-sky-300">
                    Sáng sớm ngày làm việc tiếp theo, Thủ thư sẽ mở hòm đối soát tình trạng sách. Hệ thống sẽ lập tức gửi <strong>Thông báo chuông In-App + Email kết quả đối soát</strong> về tài khoản của bạn.
                  </p>
                </div>
              </div>
            ) : (
              /* TH 2: FORM NHẬP LIỆU GỒM 3 KHU VỰC RÕ RÀNG */
              <div className="space-y-4">
                {/* -------------------------------------------------- */}
                {/* BƯỚC 1: CHỌN SÁCH CẦN TRẢ                         */}
                {/* -------------------------------------------------- */}
                <div className="rounded-xl border border-border p-3.5 space-y-3 bg-card/60 shadow-2xs">
                  <div className="flex items-center justify-between pb-1 border-b border-border">
                    <span className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                      <BookOpen className="w-3.5 h-3.5 text-sky-600" />
                      Bước 1: Chọn sách cần trả
                    </span>
                    <Badge variant={step1Done ? "default" : "outline"} className={`text-[10px] ${
                      step1Done ? "bg-emerald-600 text-white font-bold" : "text-muted-foreground"
                    }`}>
                      {step1Done ? `✓ Đã chọn ${effectiveSelectedQrs.length} cuốn` : "Chưa chọn sách"}
                    </Badge>
                  </div>

                  {/* Thanh quét / Nhập mã QR trực tiếp */}
                  <div className="space-y-1.5">
                    <div className="flex gap-2">
                      <Input
                        placeholder="Quét hoặc nhập mã QR trên sách (VD: QR-BK-1-1)..."
                        value={bookQrInput}
                        onChange={(e) => setBookQrInput(e.target.value)}
                        className="font-mono text-xs sm:text-sm h-9"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant={isCameraActive ? "destructive" : "outline"}
                        onClick={isCameraActive ? stopCamera : startCamera}
                        className="gap-1.5 shrink-0 text-xs font-semibold h-9 px-2.5"
                        title={isCameraActive ? "Tắt camera quét QR" : "Bật camera quét QR"}
                      >
                        <Camera className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">{isCameraActive ? "Tắt Camera" : "Quét Camera"}</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => fileInputRef.current?.click()}
                        className="gap-1.5 shrink-0 text-xs h-9 px-2.5 text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/40"
                        title="Tải ảnh QR từ thiết bị"
                      >
                        <Upload className="w-3.5 h-3.5 text-sky-600" />
                        <span className="hidden sm:inline">Tải ảnh QR</span>
                      </Button>
                      <input
                        type="file"
                        ref={fileInputRef}
                        accept="image/*"
                        className="hidden"
                        onChange={handleFileUpload}
                      />
                      <div id="dropbox-qr-file-temp" className="hidden" />
                    </div>
                  </div>

                  {/* Khung máy quét camera khi bật */}
                  {isCameraActive && (
                    <div className="rounded-xl overflow-hidden border-2 border-primary/80 bg-black flex flex-col items-center p-2.5 space-y-2 relative shadow-md">
                      <div className="relative w-full max-w-sm rounded-lg overflow-hidden">
                        <div id="dropbox-qr-scanner-box" className="w-full rounded-lg overflow-hidden" />
                        <div
                          className="absolute left-2 right-2 h-0.5 animate-scan z-20 pointer-events-none"
                          style={{
                            background: "linear-gradient(to right, transparent, var(--laser-color, #38bdf8), transparent)",
                            boxShadow: "0 0 12px var(--laser-color, #38bdf8)",
                          }}
                        />
                      </div>
                      <div className="flex items-center justify-between w-full px-1">
                        <p className="text-white/80 text-[11px] font-medium animate-pulse">
                          Hướng camera vào mã QR dán trên gáy sách
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          onClick={stopCamera}
                          className="h-6 text-[11px] gap-1 px-2"
                        >
                          <X className="w-3 h-3" /> Tắt
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Kiểm tra trực tiếp bản sao vừa quét/nhập */}
                  {checkingCopy && (
                    <div className="p-2.5 rounded-lg bg-muted/40 border border-border text-xs flex items-center gap-2 text-muted-foreground">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600 shrink-0" />
                      <span>Đang kiểm tra mã bản sao...</span>
                    </div>
                  )}

                  {!checkingCopy && copyLookupError && (
                    <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-300 dark:border-red-800 text-xs flex items-start gap-2.5">
                      <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="text-red-900 dark:text-red-200 font-medium">{copyLookupError}</p>
                        {suggestedCorrectQr && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setBookQrInput(suggestedCorrectQr)}
                            className="h-6 text-[10px] border-red-300 bg-white dark:bg-slate-900 text-red-800 dark:text-red-300 hover:bg-red-100 mt-0.5"
                          >
                            Chọn đúng mã đang mượn: {suggestedCorrectQr}
                          </Button>
                        )}
                      </div>
                    </div>
                  )}

                  {!checkingCopy && copyPreview && isCopyEligible && (
                    <div className="p-2.5 rounded-lg bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-300 dark:border-emerald-800 text-xs flex items-center justify-between gap-2.5">
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0">
                          <BookOpen className="w-4 h-4" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="font-bold text-foreground truncate">{copyPreview.book_title || copyPreview.title}</p>
                          <p className="text-[10px] text-muted-foreground font-mono truncate">
                            Mã: {copyPreview.qr_code} • {copyPreview.location || "Kho lưu hành"}
                          </p>
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        onClick={handleAddPreviewToSelected}
                        className="h-7 text-xs font-semibold gap-1 bg-emerald-600 hover:bg-emerald-700 text-white shrink-0 shadow-2xs"
                      >
                        <Plus className="w-3.5 h-3.5" /> Thêm
                      </Button>
                    </div>
                  )}

                  {!checkingCopy && copyPreview && !isCopyEligible && (
                    <div className={`p-2.5 rounded-lg border text-xs flex items-start gap-2.5 ${
                      isAlreadyPendingInDropBox
                        ? "bg-amber-50 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800"
                        : "bg-red-50 dark:bg-red-950/30 border-red-300 dark:border-red-800"
                    }`}>
                      {isAlreadyPendingInDropBox ? (
                        <Clock className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="font-bold text-foreground truncate">{copyPreview.book_title || copyPreview.title}</p>
                        <p className={`text-[11px] font-medium leading-relaxed ${
                          isAlreadyPendingInDropBox ? "text-amber-900 dark:text-amber-200" : "text-red-900 dark:text-red-200"
                        }`}>
                          {invalidCopyReason}
                        </p>
                        {suggestedCorrectQr && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setBookQrInput(suggestedCorrectQr)}
                            className="h-6 text-[10px] border-red-300 bg-white dark:bg-slate-900 text-red-800 dark:text-red-300 hover:bg-red-100 mt-0.5"
                          >
                            Chuyển sang đúng mã: {suggestedCorrectQr}
                          </Button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Danh sách chọn nhanh từ sách đang mượn */}
                  {myBorrowingBooks.length > 0 ? (
                    <div className="space-y-2 pt-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-muted-foreground flex items-center gap-1.5">
                          Sách bạn đang mượn ({myBorrowingBooks.length} cuốn):
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={handleToggleSelectAll}
                          className="h-6 text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:bg-sky-100/50 dark:hover:bg-sky-950/40 px-2 gap-1 cursor-pointer"
                        >
                          {isAllSelected ? (
                            <>
                              <Square className="w-3.5 h-3.5" /> Bỏ chọn tất cả
                            </>
                          ) : (
                            <>
                              <CheckSquare className="w-3.5 h-3.5" /> Chọn tất cả ({myBorrowingBooks.length})
                            </>
                          )}
                        </Button>
                      </div>

                      {/* Danh sách dạng dòng gọn gàng, có scroll mượt */}
                      <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                        {myBorrowingBooks.map((b: any) => {
                          const isSelected = selectedBooks.some(
                            (item) => item.qr_code.toUpperCase() === String(b.qr_code || "").trim().toUpperCase()
                          );
                          const isOverdue = b.due_date && new Date(b.due_date) < new Date();

                          return (
                            <div
                              key={b.id || b.qr_code}
                              onClick={() => toggleBookSelection(b)}
                              className={`p-2 rounded-lg border text-xs cursor-pointer transition-all flex items-center justify-between gap-2.5 select-none ${
                                isSelected
                                  ? "border-sky-500 bg-sky-50/90 dark:bg-sky-950/40 text-sky-950 dark:text-sky-100 font-medium shadow-2xs ring-1 ring-sky-400/30"
                                  : "bg-muted/30 hover:bg-muted/70 text-foreground border-border"
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                <div className="shrink-0 text-sky-600 dark:text-sky-400">
                                  {isSelected ? (
                                    <CheckSquare className="w-4 h-4 fill-sky-600 text-white dark:fill-sky-500" />
                                  ) : (
                                    <Square className="w-4 h-4 text-muted-foreground" />
                                  )}
                                </div>
                                <div className="min-w-0 flex-1">
                                  <p className="truncate font-semibold text-foreground text-xs leading-snug">
                                    {b.book_title || b.title}
                                  </p>
                                  <div className="flex items-center gap-2 text-[10px] text-muted-foreground font-mono mt-0.5">
                                    <span>{b.qr_code}</span>
                                    {b.due_date && (
                                      <span className={isOverdue ? "text-amber-600 dark:text-amber-400 font-semibold" : ""}>
                                        • Hạn: {new Date(b.due_date).toLocaleDateString("vi-VN")}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                              <span className={`text-[10px] shrink-0 font-medium px-2 py-0.5 rounded-md ${
                                isSelected
                                  ? "bg-sky-600 text-white"
                                  : "bg-muted text-muted-foreground"
                              }`}>
                                {isSelected ? "✓ Đã chọn" : "Bấm chọn"}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    isReaderRole && (
                      <div className="p-2.5 rounded-lg bg-muted/40 border border-border text-xs text-muted-foreground flex items-center gap-2">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                        <span>Bạn không có sách mượn cần trả, có thể quét hoặc nhập mã QR sách trực tiếp ở trên.</span>
                      </div>
                    )
                  )}

                  {/* Thanh tổng hợp số lượng sách đã chọn (Thay thế khối badge trùng lặp) */}
                  {effectiveSelectedQrs.length > 0 && (
                    <div className="rounded-lg bg-sky-50/90 dark:bg-sky-950/40 border border-sky-300 dark:border-sky-800 p-2.5 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <div className="flex items-center gap-1.5 font-bold text-sky-950 dark:text-sky-200">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          <span>Đã chọn trả {effectiveSelectedQrs.length} cuốn sách</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setShowSelectedDetails(!showSelectedDetails)}
                            className="h-6 text-[10px] font-semibold text-sky-700 dark:text-sky-300 px-1.5 gap-0.5"
                          >
                            {showSelectedDetails ? (
                              <>Thu gọn <ChevronUp className="w-3 h-3" /></>
                            ) : (
                              <>Xem mã ({effectiveSelectedQrs.length}) <ChevronDown className="w-3 h-3" /></>
                            )}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => { setSelectedBooks([]); setBookQrInput(""); }}
                            className="h-6 text-[10px] text-destructive hover:bg-destructive/10 px-1.5"
                          >
                            Xóa chọn
                          </Button>
                        </div>
                      </div>

                      {/* Khay mở rộng xem chi tiết từng cuốn đã chọn khi cần */}
                      {showSelectedDetails && (
                        <div className="flex flex-wrap gap-1.5 pt-1.5 border-t border-sky-200 dark:border-sky-800 max-h-24 overflow-y-auto pr-1">
                          {selectedBooks.map((item) => (
                            <span
                              key={item.qr_code}
                              className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-sky-200 dark:border-sky-800 text-[10px] text-foreground shadow-2xs"
                            >
                              <span className="truncate max-w-[130px] font-medium" title={item.book_title}>{item.book_title}</span>
                              <code className="text-sky-700 dark:text-sky-400 font-mono font-bold">
                                {item.qr_code}
                              </code>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedBooks((prev) => prev.filter((x) => x.qr_code !== item.qr_code));
                                }}
                                className="text-muted-foreground hover:text-destructive p-0.5 rounded"
                                title="Bỏ cuốn này"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* -------------------------------------------------- */}
                {/* BƯỚC 2: ẢNH MINH CHỨNG THẢ SÁCH (BẮT BUỘC)         */}
                {/* -------------------------------------------------- */}
                <div className="rounded-xl border border-border p-3.5 space-y-3 bg-card/60 shadow-2xs">
                  <div className="flex items-center justify-between pb-1 border-b border-border">
                    <span className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                      <ImageIcon className="w-3.5 h-3.5 text-sky-600" />
                      Bước 2: Ảnh minh chứng thả sách
                    </span>
                    <Badge variant={proofImages.length > 0 ? "default" : "destructive"} className={`text-[10px] ${
                      proofImages.length > 0 ? "bg-emerald-600 text-white font-bold" : ""
                    }`}>
                      {proofImages.length > 0 ? `✓ ${proofImages.length} ảnh minh chứng` : "* Bắt buộc"}
                    </Badge>
                  </div>

                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    Chụp hoặc tải ảnh sách đặt tại khe Hòm trả 24/7 làm căn cứ đối soát cho Thủ thư (hỗ trợ nhiều ảnh).
                  </p>

                  {/* Khung máy ảnh chụp minh chứng khi bật */}
                  {isProofCameraActive && (
                    <div className="rounded-xl overflow-hidden border-2 border-sky-500 bg-black flex flex-col items-center p-2.5 space-y-2">
                      <video
                        ref={proofVideoRef}
                        autoPlay
                        playsInline
                        muted
                        className="w-full max-h-48 object-cover rounded-lg"
                      />
                      <div className="flex items-center justify-between w-full px-1 text-white text-[10px]">
                        <span>Đã chụp: <strong>{proofImages.length}</strong> ảnh</span>
                        <span className="text-white/70">Bấm 'Chụp' để lưu ảnh</span>
                      </div>
                      <div className="flex items-center gap-2 w-full">
                        <Button
                          type="button"
                          onClick={captureProofFromCamera}
                          className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-8 font-bold gap-1.5 shadow-sm"
                        >
                          <Camera className="w-3.5 h-3.5" />
                          Chụp ảnh #{proofImages.length + 1}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={stopProofCamera}
                          className="text-xs h-8 px-3 font-semibold"
                        >
                          {proofImages.length > 0 ? `Xong (${proofImages.length})` : "Đóng"}
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Lưới thumbnail ảnh đã đính kèm */}
                  {proofImages.length > 0 && (
                    <div className="space-y-2">
                      <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                        {proofImages.map((imgUrl, idx) => (
                          <div
                            key={idx}
                            className="group relative rounded-lg overflow-hidden border border-emerald-400 bg-slate-900 aspect-video shadow-2xs"
                          >
                            <img
                              src={imgUrl}
                              alt={`Ảnh minh chứng #${idx + 1}`}
                              className="w-full h-full object-cover"
                            />
                            <div className="absolute top-1 left-1 bg-black/70 text-white text-[9px] font-mono px-1 py-0.5 rounded backdrop-blur-xs font-bold">
                              #{idx + 1}
                            </div>
                            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center gap-1.5 transition-opacity">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => setPreviewZoomImage(imgUrl)}
                                className="h-6 w-6 p-0 bg-white/90 hover:bg-white text-slate-800 rounded-full"
                                title="Xem phóng to"
                              >
                                <Eye className="w-3 h-3" />
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="destructive"
                                onClick={() => setProofImages((prev) => prev.filter((_, i) => i !== idx))}
                                className="h-6 w-6 p-0 rounded-full"
                                title="Xóa ảnh này"
                              >
                                <Trash2 className="w-3 h-3" />
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="flex items-center justify-between pt-1">
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={startProofCamera}
                            className="h-7 text-[11px] font-semibold gap-1 text-sky-700 dark:text-sky-300"
                          >
                            <Camera className="w-3 h-3 text-sky-600" />
                            + Chụp thêm
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => proofFileInputRef.current?.click()}
                            className="h-7 text-[11px] font-semibold gap-1 text-sky-700 dark:text-sky-300"
                          >
                            <Upload className="w-3 h-3 text-sky-600" />
                            + Tải thêm
                          </Button>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setProofImages([])}
                          className="h-7 text-[11px] text-destructive hover:bg-destructive/10 px-2"
                        >
                          Xóa tất cả
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Nút bấm ban đầu khi chưa có ảnh */}
                  {proofImages.length === 0 && !isProofCameraActive && (
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={startProofCamera}
                        className="flex-1 h-9 text-xs font-semibold gap-1.5 border-amber-300/90 bg-amber-50/50 text-amber-900 dark:text-amber-200 hover:bg-amber-100/70 dark:bg-amber-950/30"
                      >
                        <Camera className="w-4 h-4 text-amber-700 dark:text-amber-300" />
                        Bật Camera chụp ảnh
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => proofFileInputRef.current?.click()}
                        className="flex-1 h-9 text-xs font-semibold gap-1.5 border-amber-300/90 bg-amber-50/50 text-amber-900 dark:text-amber-200 hover:bg-amber-100/70 dark:bg-amber-950/30"
                      >
                        <Upload className="w-4 h-4 text-amber-700 dark:text-amber-300" />
                        Tải ảnh minh chứng
                      </Button>
                    </div>
                  )}

                  <input
                    type="file"
                    ref={proofFileInputRef}
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={handleProofFileUpload}
                  />
                </div>

                {/* -------------------------------------------------- */}
                {/* BƯỚC 3: GHI CHÚ TÌNH TRẠNG & TÓM TẮT QUY TRÌNH      */}
                {/* -------------------------------------------------- */}
                <div className="rounded-xl border border-border p-3.5 space-y-2.5 bg-card/60 shadow-2xs">
                  <div className="flex items-center justify-between pb-1 border-b border-border">
                    <span className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                      Bước 3: Ghi chú tình trạng & Xác nhận
                    </span>
                    <span className="text-[10px] text-muted-foreground font-medium">Tùy chọn</span>
                  </div>

                  <Textarea
                    placeholder="Ghi chú nếu sách có nếp gấp trang, vết ố nhỏ từ trước..."
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    className="text-xs h-14 resize-none"
                  />

                  <div className="p-2.5 rounded-lg bg-[#FDF6EC] dark:bg-amber-950/25 border border-amber-200/80 dark:border-amber-800/50 text-[11px] text-stone-700 dark:text-amber-100/85 leading-relaxed flex items-start gap-1.5">
                    <span className="shrink-0 font-bold">💡</span>
                    <span>
                      <strong>Quy trình chốt mốc trả:</strong> Hệ thống lưu thời điểm gửi và ảnh minh chứng ngay lập tức. Sáng mai khi Thủ thư mở hòm kiểm đếm sẽ có <strong>Thông báo chuông + Email biên lai</strong> gửi về tài khoản của bạn.
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* ======================================================== */}
          {/* PHẦN C: FOOTER CỐ ĐỊNH Ở ĐÁY MODAL (KHÔNG CUỘN THEO BODY) */}
          {/* ======================================================== */}
          <DialogFooter className="px-4 py-3 bg-slate-50 dark:bg-slate-900/90 border-t border-border flex items-center justify-between gap-3 shrink-0">
            {receiptData ? (
              <div className="flex items-center justify-between w-full">
                <span className="text-xs text-muted-foreground font-mono">
                  Mã biên lai: {receiptData.slipCode || receiptData.items?.[0]?.copyQr || "PM-DROP"}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setReceiptData(null);
                      setBookQrInput("");
                      setCopyPreview(null);
                      setCopyLookupError(null);
                      setNote("");
                      setProofImages([]);
                      setSelectedBooks([]);
                      setShowSelectedDetails(false);
                    }}
                    className="text-xs"
                  >
                    Ghi nhận lượt khác
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => onOpenChange(false)}
                    className="bg-sky-600 hover:bg-sky-700 text-white font-semibold text-xs"
                  >
                    Hoàn tất & Đóng
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between w-full">
                {/* Trạng thái xác thực bên trái */}
                <div className="min-w-0 pr-2">
                  {effectiveSelectedQrs.length === 0 ? (
                    <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1 truncate">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> Chưa chọn sách cần trả
                    </span>
                  ) : proofImages.length === 0 ? (
                    <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1 truncate">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" /> Cần chụp hoặc tải ảnh minh chứng
                    </span>
                  ) : checkingCopy ? (
                    <span className="text-[11px] text-sky-600 font-medium flex items-center gap-1 truncate">
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> Đang kiểm tra mã QR...
                    </span>
                  ) : (
                    <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold flex items-center gap-1 truncate">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> Sẵn sàng: {effectiveSelectedQrs.length} cuốn • {proofImages.length} ảnh
                    </span>
                  )}
                </div>

                {/* Các nút bấm hành động bên phải */}
                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => onOpenChange(false)}
                    disabled={isSubmitting}
                    className="text-xs h-8"
                  >
                    Hủy
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleSubmitDrop}
                    disabled={!isFormValid}
                    className={`h-8 px-3 text-xs font-bold gap-1.5 shadow-xs transition-all ${
                      isFormValid
                        ? "bg-amber-700 hover:bg-amber-800 text-white"
                        : "bg-muted text-muted-foreground opacity-60 cursor-not-allowed"
                    }`}
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Đang ghi nhận...</span>
                      </>
                    ) : (
                      <>
                        <Inbox className="w-3.5 h-3.5" />
                        <span>Xác nhận trả sách ({effectiveSelectedQrs.length})</span>
                      </>
                    )}
                  </Button>
                </div>
              </div>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Enlarged Photo Preview Dialog */}
      <Dialog open={Boolean(previewZoomImage)} onOpenChange={(v) => !v && setPreviewZoomImage(null)}>
        <DialogContent className="max-w-2xl p-3">
          <DialogTitle className="text-sm font-bold flex items-center gap-1.5">
            <ImageIcon className="w-4 h-4 text-sky-600" />
            Chi tiết ảnh minh chứng thả hòm 24/7
          </DialogTitle>
          <div className="rounded-xl overflow-hidden border bg-slate-950 flex items-center justify-center max-h-[70vh]">
            {previewZoomImage && (
              <img
                src={previewZoomImage}
                alt="Phóng to ảnh minh chứng"
                className="max-h-[70vh] w-auto object-contain"
              />
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setPreviewZoomImage(null)}>
              Đóng
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
export default SmartBookDropModal;
