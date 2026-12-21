import { useState, useEffect, useMemo, useRef } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Inbox, CheckCircle2, AlertTriangle, XCircle, RefreshCw,
  BookOpen, Clock, ShieldCheck, User, Image as ImageIcon, Eye,
  Search, ZoomIn, MapPin, Calendar, Sparkles, ChevronRight, X, AlertOctagon,
  FileText, History, Check, ArrowRight, MessageSquare, QrCode, Camera, Upload
} from "lucide-react";
import { Html5Qrcode } from "html5-qrcode";
import { stopHtml5QrcodeSafely } from "@/utils/cameraManager";
import { toast } from "sonner";
import api from "@/services/api";
import { useConfirm } from "@/hooks/use-confirm";
import { ReturnSlipModal, type ReturnSlipData } from "@/components/return-slip-modal";

interface BookDropAuditModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: () => void;
  initialTab?: "pending" | "missing";
}

const parseProofImages = (raw: any): string[] => {
  if (!raw) return [];
  const s = String(raw).trim();
  if (s.startsWith("[") && s.endsWith("]")) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) return arr.filter(Boolean);
    } catch {}
  }
  return [s].filter(Boolean);
};

export function BookDropAuditModal({ open, onOpenChange, onSuccess, initialTab = "pending" }: BookDropAuditModalProps) {
  const { confirm, ConfirmDialogComponent } = useConfirm();
  const [activeTab, setActiveTab] = useState<"pending" | "missing">(initialTab);
  const [dropItems, setDropItems] = useState<any[]>([]);
  const [missingItems, setMissingItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedRecordId, setSelectedRecordId] = useState<number | null>(null);
  const [selectedMissingId, setSelectedMissingId] = useState<number | null>(null);

  // Trạng thái quét mã vạch/QR cho sách vật lý lấy từ Hòm trả 24/7 (Giai đoạn 2)
  const [barcodeInput, setBarcodeInput] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<any | null>(null);
  const [scannedHighlightRecordId, setScannedHighlightRecordId] = useState<number | null>(null);

  // Trạng thái camera quét QR khi kiểm kê Hòm trả 24/7
  const [qrCameraOpen, setQrCameraOpen] = useState(false);
  const [isCameraRunning, setIsCameraRunning] = useState(false);
  const qrScannerRef = useRef<Html5Qrcode | null>(null);
  const qrFileInputRef = useRef<HTMLInputElement | null>(null);

  const stopDropBoxCamera = async () => {
    await stopHtml5QrcodeSafely(qrScannerRef, "dropbox-audit-qr-camera");
    setIsCameraRunning(false);
  };

  const startDropBoxCamera = async () => {
    await stopDropBoxCamera();
    setIsCameraRunning(true);
    setTimeout(async () => {
      try {
        const el = document.getElementById("dropbox-audit-qr-camera");
        if (!el) {
          setIsCameraRunning(false);
          return;
        }
        const scanner = new Html5Qrcode("dropbox-audit-qr-camera");
        qrScannerRef.current = scanner;
        await scanner.start(
          { facingMode: "environment" },
          { fps: 10, qrbox: { width: 220, height: 220 } },
          async (decodedText) => {
            const cleaned = decodedText.trim();
            if (!cleaned) return;
            await stopDropBoxCamera();
            setQrCameraOpen(false);
            setBarcodeInput(cleaned);
            handleScanBarcode(cleaned);
          },
          () => {}
        );
      } catch (err) {
        console.error("Không thể mở camera quét QR Hòm 24/7:", err);
        setIsCameraRunning(false);
        toast.warning("Không thể truy cập Camera. Bạn có thể bấm 'Tải ảnh QR từ máy' hoặc nhập mã trực tiếp.");
      }
    }, 180);
  };

  const handleOpenDropBoxCamera = () => {
    setQrCameraOpen(true);
    startDropBoxCamera();
  };

  const handleCloseDropBoxCamera = async () => {
    await stopDropBoxCamera();
    setQrCameraOpen(false);
  };

  const handleQrImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await stopDropBoxCamera();
    try {
      const tempScanner = new Html5Qrcode("dropbox-audit-qr-file-temp");
      const decoded = await tempScanner.scanFile(file, false);
      tempScanner.clear();
      const cleaned = decoded.trim();
      setQrCameraOpen(false);
      setBarcodeInput(cleaned);
      handleScanBarcode(cleaned);
    } catch {
      toast.error("Không đọc được mã QR/Barcode từ hình ảnh này. Vui lòng thử ảnh rõ nét hơn!");
    } finally {
      e.target.value = "";
    }
  };

  useEffect(() => {
    return () => {
      stopDropBoxCamera();
    };
  }, []);

  const handleScanBarcode = async (codeOverride?: string) => {
    const raw = (typeof codeOverride === "string" ? codeOverride : barcodeInput).trim();
    if (!raw) return;

    setScanning(true);
    setScanResult(null);
    try {
      const res = await api.post("/borrow/drop-box-scan", { qrCode: raw });
      const payload = res.data;
      setScanResult(payload);

      if (payload.scanType === "DECLARED_PENDING_AUDIT" && payload.data?.recordId) {
        setActiveTab("pending");
        setSelectedRecordId(payload.data.recordId);
        setScannedHighlightRecordId(payload.data.recordId);
        toast.success(payload.message || "Đã tìm thấy sách khai báo trước!");
      } else if (payload.scanType === "UNANNOUNCED_DROP") {
        toast.info(payload.message || "Phát hiện sách thả hòm chưa khai báo trước!");
      } else if (payload.scanType === "UNKNOWN_ITEM") {
        toast.warning(payload.message || "Mã không thuộc thư viện (Lost & Found)");
      } else if (payload.scanType === "NO_ACTIVE_LOAN") {
        toast.info(payload.message || "Bản sao không có phiếu mượn mở");
      } else if (!payload.success) {
        toast.error(payload.message || "Dữ liệu mâu thuẫn cần đối chiếu thủ công");
      }
    } catch (err: any) {
      const msg = err.response?.data?.message || "Lỗi khi quét nhận diện mã sách";
      toast.error(msg);
      setScanResult({
        success: false,
        scanType: "ERROR",
        message: msg
      });
    } finally {
      setScanning(false);
    }
  };

  // Trạng thái ghi chú điều tra cho sự cố thiếu sách
  const [newProgressNote, setNewProgressNote] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  // Hộp thoại lập biên bản hư hỏng/mất sách (khắc phục hiện vật phi tài chính)
  const [damageDialogOpen, setDamageDialogOpen] = useState(false);
  const [selectedRecordForDamage, setSelectedRecordForDamage] = useState<any | null>(null);
  const [damageNote, setDamageNote] = useState("Rách trang sách / ướt bìa");
  const [damageSeverity, setDamageSeverity] = useState<"minor" | "moderate" | "severe" | "lost">("moderate");
  const [remediationAction, setRemediationAction] = useState("Khắc phục / Phục hồi nguyên trạng sách dưới sự hướng dẫn của thủ thư");
  const [submittingAction, setSubmittingAction] = useState(false);
  const [previewProofImg, setPreviewProofImg] = useState<{ url: string; title: string; reader: string; time?: string } | null>(null);
  const [issuedReturnSlip, setIssuedReturnSlip] = useState<ReturnSlipData | null>(null);
  const [returnSlipOpen, setReturnSlipOpen] = useState(false);

  const fetchAllDropBoxData = async () => {
    setLoading(true);
    try {
      const [pendingRes, missingRes] = await Promise.all([
        api.get("/borrow/drop-box-items"),
        api.get("/borrow/drop-box-missing").catch(() => ({ data: [] }))
      ]);

      const pendingData = Array.isArray(pendingRes.data) ? pendingRes.data : [];
      const missingData = Array.isArray(missingRes.data) ? missingRes.data : [];

      setDropItems(pendingData);
      setMissingItems(missingData);

      if (pendingData.length > 0) {
        setSelectedRecordId((prev) => (prev && pendingData.some((it) => it.record_id === prev) ? prev : pendingData[0].record_id));
      } else {
        setSelectedRecordId(null);
      }

      if (missingData.length > 0) {
        setSelectedMissingId((prev) => (prev && missingData.some((it) => it.record_id === prev) ? prev : missingData[0].record_id));
      } else {
        setSelectedMissingId(null);
      }
    } catch (e) {
      console.error("Lỗi khi tải dữ liệu hòm 24/7:", e);
      toast.error("Không thể tải danh sách sách trong hòm 24/7");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      fetchAllDropBoxData();
      setNewProgressNote("");
    }
  }, [open, initialTab]);

  const handleAuditAction = async (
    recordId: number,
    action: "verify_intact" | "report_damaged" | "report_missing",
    note?: string,
    severity?: "minor" | "moderate" | "severe" | "lost",
    remedAction?: string
  ) => {
    setSubmittingAction(true);
    try {
      const res = await api.post("/borrow/drop-box-audit", {
        recordId,
        action,
        auditNote: note,
        severity,
        remediationAction: remedAction,
      });
      toast.success(res.data.message || "Đã hoàn tất đối soát cuốn sách!");
      await fetchAllDropBoxData();
      setDamageDialogOpen(false);
      setSelectedRecordForDamage(null);
      if (res.data?.returnSlip) {
        setIssuedReturnSlip(res.data.returnSlip);
        setReturnSlipOpen(true);
      }
      if (onSuccess) onSuccess();
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Lỗi khi đối soát");
    } finally {
      setSubmittingAction(false);
    }
  };

  const handleResolveMissing = async (
    recordId: number,
    resolutionType: "add_note" | "found_intact" | "confirm_lost",
    customNote?: string,
    customSeverity?: "minor" | "moderate" | "severe" | "lost",
    customRemediation?: string
  ) => {
    setSubmittingAction(true);
    try {
      const res = await api.post("/borrow/drop-box-missing/resolve", {
        recordId,
        resolutionType,
        note: customNote,
        severity: customSeverity || damageSeverity,
        remediationAction: customRemediation || remediationAction,
      });
      toast.success(res.data.message || "Đã cập nhật xử lý sự cố thành công!");
      setNewProgressNote("");
      await fetchAllDropBoxData();
      setDamageDialogOpen(false);
      setSelectedRecordForDamage(null);
      if (res.data?.returnSlip) {
        setIssuedReturnSlip(res.data.returnSlip);
        setReturnSlipOpen(true);
      }
      if (onSuccess) onSuccess();
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Lỗi khi xử lý sự cố");
    } finally {
      setSubmittingAction(false);
    }
  };

  // Lọc danh sách sách chờ kiểm kê theo từ khóa tìm kiếm
  const filteredPendingItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return dropItems;
    return dropItems.filter((it) => (
      it.book_title?.toLowerCase().includes(q) ||
      it.copy_qr?.toLowerCase().includes(q) ||
      it.reader_name?.toLowerCase().includes(q) ||
      it.card_number?.toLowerCase().includes(q)
    ));
  }, [dropItems, searchTerm]);

  // Lọc danh sách sự cố thiếu sách theo từ khóa tìm kiếm
  const filteredMissingItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return missingItems;
    return missingItems.filter((it) => (
      it.book_title?.toLowerCase().includes(q) ||
      it.copy_qr?.toLowerCase().includes(q) ||
      it.reader_name?.toLowerCase().includes(q) ||
      it.card_number?.toLowerCase().includes(q) ||
      it.drop_box_audit_note?.toLowerCase().includes(q)
    ));
  }, [missingItems, searchTerm]);

  // Danh sách bản ghi đang hiển thị theo tab hiện tại
  const currentPendingRecord = useMemo(() => {
    if (!filteredPendingItems.length) return null;
    return filteredPendingItems.find((it) => it.record_id === selectedRecordId) || filteredPendingItems[0];
  }, [filteredPendingItems, selectedRecordId]);

  const currentMissingRecord = useMemo(() => {
    if (!filteredMissingItems.length) return null;
    return filteredMissingItems.find((it) => it.record_id === selectedMissingId) || filteredMissingItems[0];
  }, [filteredMissingItems, selectedMissingId]);

  const currentProofList = useMemo(() => {
    const target = activeTab === "pending" ? currentPendingRecord : currentMissingRecord;
    if (!target) return [];
    return parseProofImages(target.drop_box_proof_image);
  }, [activeTab, currentPendingRecord, currentMissingRecord]);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-[850px] w-[95vw] sm:w-full p-0 overflow-hidden rounded-2xl shadow-2xl border border-sky-500/30 max-h-[85vh] flex flex-col bg-background">
          
          {/* ======================================================== */}
          {/* 1. HEADER PASTEL ẤM: ĐỐI SOÁT & QUẢN LÝ SỰ CỐ HÒM 24/7   */}
          {/* ======================================================== */}
          <div className="bg-gradient-to-r from-[#FDF6EC] via-[#FBF0E0] to-[#F5E4CC] dark:from-amber-950/50 dark:via-stone-900 dark:to-amber-950/40 px-4 py-3 sm:px-5 sm:py-3.5 text-stone-900 dark:text-amber-50 flex flex-col gap-2.5 border-b border-amber-200/80 dark:border-amber-800/40 shrink-0">
            <div className="flex items-center justify-between gap-3 pr-6">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-9 w-9 rounded-xl bg-amber-600/15 flex items-center justify-center shrink-0 border border-amber-500/25 shadow-2xs">
                  <Inbox className="w-4.5 h-4.5 text-amber-800 dark:text-amber-300" />
                </div>
                <div className="min-w-0">
                  <DialogTitle className="text-base sm:text-lg font-extrabold text-stone-900 dark:text-amber-50 tracking-tight truncate">
                    Đối Soát Sách Trả Ngoài Giờ (Hòm 24/7)
                  </DialogTitle>
                  <DialogDescription className="text-stone-600 dark:text-amber-200/75 text-[11px] truncate mt-0.5">
                    Kiểm đếm sách thực tế trong hòm & theo dõi các trường hợp sai lệch thiếu sách
                  </DialogDescription>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={fetchAllDropBoxData}
                  disabled={loading}
                  className="h-8 w-8 text-amber-900 dark:text-amber-200 hover:bg-amber-200/50 rounded-lg transition-colors cursor-pointer"
                  title="Làm mới danh sách"
                >
                  <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                </Button>
              </div>
            </div>

            {/* TAB BAR 2 CHẾ ĐỘ: CHỜ ĐỐI SOÁT & SỰ CỐ THIẾU SÁCH */}
            <div className="flex items-center gap-2 pt-2 border-t border-amber-200/70 dark:border-amber-800/40 text-xs">
              <button
                type="button"
                onClick={() => setActiveTab("pending")}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold transition-all cursor-pointer select-none border ${
                  activeTab === "pending"
                    ? "bg-amber-700 text-white border-amber-700 shadow-xs"
                    : "bg-white/75 text-stone-700 border-amber-200/80 hover:bg-white dark:bg-stone-800/70 dark:text-stone-200"
                }`}
              >
                <Inbox className="w-3.5 h-3.5" />
                <span>Chờ đối soát ({dropItems.length})</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("missing")}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold transition-all cursor-pointer select-none border ${
                  activeTab === "missing"
                    ? "bg-red-600 text-white border-red-600 shadow-xs"
                    : missingItems.length > 0
                    ? "bg-red-50 text-red-700 hover:bg-red-100 border-red-200"
                    : "bg-white/75 text-stone-700 border-amber-200/80 hover:bg-white dark:bg-stone-800/70 dark:text-stone-200"
                }`}
              >
                <AlertOctagon className="w-3.5 h-3.5" />
                <span>Sự cố thiếu sách ({missingItems.length})</span>
                {missingItems.length > 0 && activeTab !== "missing" && (
                  <span className="w-2 h-2 rounded-full bg-red-500 animate-ping inline-block ml-0.5" />
                )}
              </button>
            </div>
          </div>

          {/* ======================================================== */}
          {/* 2. THANH QUÉT QR / MÃ VẠCH TRỰC TIẾP TẠI HÒM TRẢ         */}
          {/* ======================================================== */}
          <div className="px-4 py-2 sm:px-5 bg-[#FDF9F3] dark:bg-stone-900/50 border-b border-amber-200/60 dark:border-amber-900/40 flex flex-col gap-2 shrink-0">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <QrCode className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-sky-700 dark:text-sky-400" />
                <Input
                  placeholder="Quét mã vạch / nhập mã QR bản sao sách rồi nhấn Enter..."
                  value={barcodeInput}
                  onChange={(e) => setBarcodeInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleScanBarcode();
                    }
                  }}
                  disabled={scanning}
                  className="pl-9 pr-8 text-xs h-8 bg-background border-sky-300/80 dark:border-sky-700 font-mono"
                />
                {barcodeInput && (
                  <button
                    type="button"
                    onClick={() => { setBarcodeInput(""); setScanResult(null); }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground text-xs"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleOpenDropBoxCamera}
                disabled={scanning}
                className="h-8 px-2.5 text-xs gap-1.5 border-sky-300 text-sky-800 dark:text-sky-300 hover:bg-sky-100/70 dark:hover:bg-sky-900/40 shrink-0 font-semibold cursor-pointer"
                title="Mở Camera quét mã QR hoặc tải ảnh QR từ máy"
              >
                <Camera className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Quét Camera</span>
              </Button>

              <Button
                size="sm"
                onClick={() => handleScanBarcode()}
                disabled={scanning || !barcodeInput.trim()}
                className="bg-sky-700 hover:bg-sky-800 text-white text-xs h-8 px-3 shrink-0 font-medium cursor-pointer"
              >
                {scanning ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                    Đang tìm...
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5 mr-1.5" />
                    Nhận diện
                  </>
                )}
              </Button>
            </div>

            {/* Thẻ kết quả quét QR */}
            {scanResult && (
              <div className="animate-in fade-in-50 duration-200">
                {scanResult.scanType === "DECLARED_PENDING_AUDIT" && (
                  <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-900 dark:text-emerald-200 text-xs flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                      <span className="truncate">
                        <strong>Đã khai báo trước:</strong> «{scanResult.data?.bookTitle}» ({scanResult.data?.copyQr}) • Độc giả: {scanResult.data?.readerName}
                      </span>
                    </div>
                    <Badge variant="outline" className="border-emerald-500/50 text-emerald-700 dark:text-emerald-300 text-[10px] shrink-0">
                      Đã định vị dòng
                    </Badge>
                  </div>
                )}

                {scanResult.scanType === "UNANNOUNCED_DROP" && (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/40 text-xs space-y-2">
                    <div className="flex items-center justify-between">
                      <Badge className="bg-amber-600 text-white font-bold flex items-center gap-1 text-[10px]">
                        <Sparkles className="w-3 h-3" /> Sách thả hòm chưa khai báo trước
                      </Badge>
                      <span className="font-mono text-muted-foreground text-[10px]">{scanResult.data?.copyQr}</span>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-1">
                      <div className="min-w-0">
                        <p className="font-bold text-foreground text-xs truncate">«{scanResult.data?.bookTitle}»</p>
                        <p className="text-muted-foreground text-[11px]">
                          Độc giả: <strong className="text-foreground">{scanResult.data?.readerName}</strong> ({scanResult.data?.cardNumber})
                          {scanResult.data?.overdueDays > 0 ? (
                            <span className="text-red-600 font-semibold ml-2">⚠️ Trễ {scanResult.data?.overdueDays} ngày</span>
                          ) : (
                            <span className="text-emerald-600 font-semibold ml-2">✓ Đúng hạn</span>
                          )}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Button
                          size="sm"
                          onClick={() => {
                            handleAuditAction(scanResult.data.recordId, "verify_intact");
                            setScanResult(null);
                            setBarcodeInput("");
                          }}
                          disabled={submittingAction}
                          className="bg-emerald-600 hover:bg-emerald-700 text-white h-7 text-xs font-semibold px-2.5 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5 mr-1" /> Tiếp nhận nguyên vẹn
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            const d = scanResult.data || {};
                            setSelectedRecordForDamage({
                              ...d,
                              record_id: d.record_id ?? d.recordId,
                              reader_name: d.reader_name ?? d.readerName,
                              book_title: d.book_title ?? d.bookTitle,
                              copy_qr: d.copy_qr ?? d.copyQr,
                            });
                            setDamageDialogOpen(true);
                          }}
                          disabled={submittingAction}
                          className="border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10 h-7 text-xs px-2.5 cursor-pointer"
                        >
                          <AlertTriangle className="w-3.5 h-3.5 mr-1" /> Báo hư hỏng
                        </Button>
                      </div>
                    </div>
                  </div>
                )}

                {scanResult.scanType === "UNKNOWN_ITEM" && (
                  <div className="p-2.5 rounded-lg bg-orange-500/10 border border-orange-500/30 text-orange-900 dark:text-orange-200 text-xs flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-orange-600" />
                      <span>
                        <strong>Vật phẩm lạ / Lost & Found:</strong> Mã "{scanResult.data?.qrCode}" không thuộc thư viện. Vui lòng chuyển sang ngăn lưu giữ đồ thất lạc.
                      </span>
                    </div>
                    <Badge variant="outline" className="border-orange-500/50 text-orange-700 dark:text-orange-300 text-[10px] shrink-0">
                      Lost & Found
                    </Badge>
                  </div>
                )}

                {scanResult.scanType === "NO_ACTIVE_LOAN" && (
                  <div className="p-2.5 rounded-lg bg-slate-500/10 border border-slate-500/30 text-slate-800 dark:text-slate-200 text-xs flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Clock className="w-4 h-4 shrink-0 text-slate-600" />
                      <span>
                        <strong>Không có phiếu mượn mở:</strong> Bản sao «{scanResult.data?.bookTitle}» ({scanResult.data?.copyQr}) hiện ở trạng thái kho: <em>{scanResult.data?.copyStatus}</em>.
                      </span>
                    </div>
                  </div>
                )}

                {scanResult.scanType === "CONFLICT_DATA" && (
                  <div className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-red-800 dark:text-red-200 text-xs flex items-center gap-2">
                    <XCircle className="w-4 h-4 shrink-0 text-red-600" />
                    <span>{scanResult.message}</span>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* ======================================================== */}
          {/* 3. THANH TÌM KIẾM DÙNG CHUNG CHO CẢ 2 TABS               */}
          {/* ======================================================== */}
          <div className="px-4 py-2 sm:px-5 bg-slate-50 dark:bg-slate-900/60 border-b border-border flex items-center gap-2 shrink-0">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder={
                  activeTab === "pending"
                    ? "Tìm kiếm sách chờ đối soát theo tên sách, mã QR, tên/thẻ độc giả..."
                    : "Tìm kiếm sự cố thiếu sách theo tên sách, mã QR, tên/thẻ độc giả, ghi chú..."
                }
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-8 text-xs h-8 bg-background border-border"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground text-xs"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {searchTerm && (
              <span className="text-[11px] text-muted-foreground shrink-0 font-medium">
                Khớp: {activeTab === "pending" ? filteredPendingItems.length : filteredMissingItems.length} cuốn
              </span>
            )}
          </div>

          {/* ======================================================== */}
          {/* 3. NỘI DUNG CHÍNH THEO TỪNG TAB                          */}
          {/* ======================================================== */}
          <div className="flex-1 overflow-hidden flex flex-col md:flex-row min-h-0 bg-background">
            
            {/* ------------------------------------------------------ */}
            {/* TAB 1: CHỜ ĐỐI SOÁT (PENDING AUDIT)                    */}
            {/* ------------------------------------------------------ */}
            {activeTab === "pending" && (
              filteredPendingItems.length === 0 ? (
                <div className="flex-1 py-14 flex flex-col items-center justify-center text-center p-6 space-y-3">
                  <div className="w-14 h-14 rounded-2xl bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 flex items-center justify-center text-sky-600 dark:text-sky-400 shadow-xs">
                    <Inbox className="w-7 h-7 stroke-[1.5]" />
                  </div>
                  <div className="space-y-1 max-w-sm">
                    <h4 className="text-sm font-bold text-foreground">
                      {searchTerm ? "Không tìm thấy cuốn sách nào phù hợp" : "Hàng đợi kiểm đếm hiện đang trống!"}
                    </h4>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {searchTerm
                        ? "Vui lòng kiểm tra lại từ khóa tìm kiếm theo tên sách hoặc mã QR."
                        : "Toàn bộ sách độc giả gửi qua Hòm 24/7 đã được đối soát và nhập kho lưu hành đầy đủ."}
                    </p>
                  </div>
                  {searchTerm && (
                    <Button size="sm" variant="outline" onClick={() => setSearchTerm("")} className="text-xs h-8 mt-1">
                      Xóa bộ lọc
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  {/* Cột trái: Hàng đợi bản sao chờ đối soát */}
                  <div className={`w-full md:w-72 lg:w-80 border-b md:border-b-0 md:border-r border-border flex flex-col shrink-0 bg-muted/20 ${
                    filteredPendingItems.length === 1 ? "hidden md:flex" : "flex"
                  }`}>
                    <div className="px-3 py-2 border-b border-border bg-muted/40 flex items-center justify-between text-xs font-semibold text-muted-foreground">
                      <span>Chờ kiểm đếm ({filteredPendingItems.length})</span>
                      <span className="text-[10px] text-sky-600 font-mono">Bấm để xem</span>
                    </div>

                    <div className="overflow-y-auto flex-1 divide-y divide-border/60 max-h-48 md:max-h-none">
                      {filteredPendingItems.map((item) => {
                        const isSelected = item.record_id === currentPendingRecord?.record_id;
                        const isHighlighted = item.record_id === scannedHighlightRecordId;
                        const isOverdue = item.overdueDays > 0;
                        const proofCount = parseProofImages(item.drop_box_proof_image).length;

                        return (
                          <div
                            key={item.record_id}
                            onClick={() => {
                              setSelectedRecordId(item.record_id);
                              setScannedHighlightRecordId(null);
                            }}
                            className={`p-3 text-xs cursor-pointer transition-all select-none flex items-start gap-2.5 ${
                              isSelected
                                ? "bg-sky-50/90 dark:bg-sky-950/50 border-l-4 border-l-sky-600 shadow-2xs"
                                : isHighlighted
                                ? "bg-emerald-50/90 dark:bg-emerald-950/40 border-l-4 border-l-emerald-600 ring-2 ring-emerald-500/60"
                                : "hover:bg-muted/50 border-l-4 border-l-transparent"
                            }`}
                          >
                            <div className="w-9 h-12 rounded bg-muted/60 border border-border overflow-hidden shrink-0 flex items-center justify-center">
                              {item.cover_image ? (
                                <img src={item.cover_image} alt="" className="w-full h-full object-cover" />
                              ) : (
                                <BookOpen className="w-4 h-4 text-muted-foreground" />
                              )}
                            </div>

                            <div className="min-w-0 flex-1 space-y-1">
                              <p className="font-semibold text-foreground truncate text-xs leading-snug">
                                {item.book_title}
                              </p>
                              <p className="text-[10px] font-mono text-sky-700 dark:text-sky-400 truncate">
                                {item.copy_qr}
                              </p>
                              <div className="flex items-center justify-between gap-1 pt-0.5">
                                <span className="text-[10px] text-muted-foreground truncate">
                                  {item.reader_name}
                                </span>
                                {isOverdue ? (
                                  <Badge variant="destructive" className="text-[9px] px-1 py-0 h-4">
                                    +{item.overdueDays}d trễ
                                  </Badge>
                                ) : (
                                  <Badge variant="outline" className="text-[9px] px-1 py-0 h-4 text-emerald-700 border-emerald-300 bg-emerald-50 dark:bg-emerald-950/40">
                                    Đúng hạn
                                  </Badge>
                                )}
                              </div>
                              {proofCount > 0 && (
                                <span className="text-[9px] text-muted-foreground flex items-center gap-1 font-mono">
                                  <ImageIcon className="w-2.5 h-2.5 text-sky-600" /> {proofCount} ảnh minh chứng
                                </span>
                              )}
                            </div>

                            <ChevronRight className={`w-3.5 h-3.5 shrink-0 self-center text-muted-foreground transition-transform ${
                              isSelected ? "text-sky-600 translate-x-0.5" : "opacity-40"
                            }`} />
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Cột phải: Chi tiết bản sao & 3 Thao tác đối soát */}
                  {currentPendingRecord && (
                    <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
                      {/* Nhóm A: Thông tin sách & độc giả */}
                      <div className="rounded-xl border border-border bg-card p-3.5 shadow-2xs space-y-3">
                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0">
                            <div className="w-14 h-20 rounded-lg bg-muted/60 border border-border overflow-hidden shrink-0 flex items-center justify-center shadow-xs">
                              {currentPendingRecord.cover_image ? (
                                <img src={currentPendingRecord.cover_image} alt="" className="w-full h-full object-cover" />
                              ) : (
                                <BookOpen className="w-6 h-6 text-muted-foreground" />
                              )}
                            </div>
                            <div className="min-w-0 space-y-1">
                              <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                                Thông tin ấn phẩm
                              </span>
                              <h3 className="font-bold text-sm sm:text-base text-foreground leading-snug">
                                {currentPendingRecord.book_title}
                              </h3>
                              <div className="flex flex-wrap items-center gap-2 text-xs font-mono pt-0.5">
                                <span className="bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800 px-2 py-0.5 rounded-md font-bold text-[11px]">
                                  Mã: {currentPendingRecord.copy_qr}
                                </span>
                                <span className="text-muted-foreground text-[11px] flex items-center gap-1">
                                  <MapPin className="w-3 h-3 text-slate-500" />
                                  {currentPendingRecord.book_location || "Khu vực kho chính"}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="rounded-lg bg-muted/40 border border-border p-2.5 sm:text-right shrink-0 space-y-0.5">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                              Độc giả mượn
                            </span>
                            <p className="font-bold text-xs text-foreground flex sm:justify-end items-center gap-1">
                              <User className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                              <span>{currentPendingRecord.reader_name}</span>
                            </p>
                            <p className="text-[10px] font-mono text-muted-foreground">
                              Thẻ: <strong>{currentPendingRecord.card_number}</strong>
                            </p>
                          </div>
                        </div>
                      </div>

                      {/* Nhóm B: Tiếp nhận & Ảnh minh chứng */}
                      <div className="rounded-xl border border-border bg-card p-3.5 shadow-2xs space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 text-xs">
                          <div className="flex items-center gap-1.5 text-foreground font-semibold">
                            <Clock className="w-3.5 h-3.5 text-sky-600" />
                            <span>Thời điểm thả vào hòm:</span>
                            <span className="font-mono font-bold text-sky-700 dark:text-sky-300">
                              {currentPendingRecord.drop_box_at ? new Date(currentPendingRecord.drop_box_at).toLocaleString("vi-VN") : "N/A"}
                            </span>
                          </div>

                          {currentPendingRecord.overdueDays > 0 ? (
                            <Badge variant="destructive" className="text-[10px]">
                              Quá hạn {currentPendingRecord.overdueDays} ngày (Sẽ tự động đình chỉ khi đối soát)
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-emerald-700 border-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 text-[10px] font-semibold">
                              ✓ Đúng hạn khi thả hòm
                            </Badge>
                          )}
                        </div>

                        {currentPendingRecord.drop_box_audit_note && (
                          <div className="p-2 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-900 dark:text-amber-200">
                            <strong>Ghi chú của độc giả:</strong> "{currentPendingRecord.drop_box_audit_note}"
                          </div>
                        )}

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1">
                              <ImageIcon className="w-3.5 h-3.5 text-sky-600" />
                              Ảnh minh chứng khi độc giả thả vào hòm:
                            </span>
                            <span className="text-[10px] text-muted-foreground font-mono">
                              {currentProofList.length > 0 ? `${currentProofList.length} ảnh` : "Không có"}
                            </span>
                          </div>

                          {currentProofList.length > 0 ? (
                            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 pt-1">
                              {currentProofList.map((url: string, pIdx: number) => (
                                <div
                                  key={pIdx}
                                  onClick={() =>
                                    setPreviewProofImg({
                                      url,
                                      title: `${currentPendingRecord.book_title} (Ảnh #${pIdx + 1}/${currentProofList.length})`,
                                      reader: `${currentPendingRecord.reader_name} (${currentPendingRecord.card_number})`,
                                      time: currentPendingRecord.drop_box_at ? new Date(currentPendingRecord.drop_box_at).toLocaleString("vi-VN") : undefined,
                                    })
                                  }
                                  className="group relative rounded-lg overflow-hidden border border-border bg-slate-900 aspect-video cursor-pointer shadow-2xs hover:border-sky-400 transition-colors"
                                >
                                  <img
                                    src={url}
                                    alt={`Ảnh minh chứng #${pIdx + 1}`}
                                    className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                                  />
                                  <div className="absolute top-1 left-1 bg-black/70 text-white text-[9px] font-mono px-1 py-0.5 rounded font-bold">
                                    #{pIdx + 1}
                                  </div>
                                  <div className="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                                    <ZoomIn className="w-4 h-4 text-white" />
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div className="p-2.5 rounded-lg bg-muted/40 border text-center text-xs text-muted-foreground">
                              Độc giả không đính kèm ảnh minh chứng.
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Nhóm C: 3 Lựa chọn kết quả đối soát */}
                      <div className="rounded-xl border border-border bg-card p-3.5 space-y-3 shadow-2xs">
                        <div className="flex items-center justify-between pb-1 border-b border-border">
                          <span className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                            <Sparkles className="w-3.5 h-3.5 text-sky-600" />
                            Kết quả đối soát thực tế tại hòm
                          </span>
                          <span className="text-[10px] text-muted-foreground">Chọn 1 trong 3 kết luận</span>
                        </div>

                        <div className="space-y-2.5">
                          {/* 1. Sách nguyên vẹn */}
                          <div className="p-3 rounded-xl border border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-950/20 hover:border-emerald-500 hover:bg-emerald-50/80 dark:hover:bg-emerald-950/40 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex items-center gap-1.5 text-emerald-800 dark:text-emerald-300 font-bold text-xs">
                                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                                <span>1. Sách nguyên vẹn</span>
                              </div>
                              <p className="text-[11px] text-emerald-900/80 dark:text-emerald-300/80 leading-snug">
                                Sách đạt chuẩn, không rách ướt. Hoàn tất mượn trả và nhập lại kho lưu hành.
                              </p>
                            </div>
                            <Button
                              size="sm"
                              disabled={submittingAction}
                              onClick={() => {
                                confirm({
                                  title: "Xác nhận đối soát sách nguyên vẹn",
                                  description: `Xác nhận cuốn "${currentPendingRecord.book_title}" (Mã: ${currentPendingRecord.copy_qr}) nguyên vẹn và hoàn tất thủ tục nhập kho? Hệ thống sẽ gửi thông báo chuông và email xác nhận cho độc giả ${currentPendingRecord.reader_name}.`,
                                  confirmText: "Xác nhận nguyên vẹn",
                                  cancelText: "Hủy",
                                  variant: "default",
                                  onConfirm: () => handleAuditAction(currentPendingRecord.record_id, "verify_intact"),
                                });
                              }}
                              className="w-full sm:w-44 h-8 px-3 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer shadow-2xs gap-1.5 shrink-0 whitespace-nowrap"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              <span>Xác nhận nhập kho</span>
                            </Button>
                          </div>

                          {/* 2. Sách rách / hư hỏng */}
                          <div className="p-3 rounded-xl border border-amber-500/40 bg-amber-50/50 dark:bg-amber-950/20 hover:border-amber-500 hover:bg-amber-50/80 dark:hover:bg-amber-950/40 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300 font-bold text-xs">
                                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                                <span>2. Rách / Hư hỏng</span>
                              </div>
                              <p className="text-[11px] text-amber-900/80 dark:text-amber-300/80 leading-snug">
                                Sách bị rách trang, viết bẩn hoặc ướt bìa. Lập biên bản yêu cầu khắc phục hiện vật.
                              </p>
                            </div>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={submittingAction}
                              onClick={() => {
                                setSelectedRecordForDamage(currentPendingRecord);
                                setDamageDialogOpen(true);
                              }}
                              className="w-full sm:w-44 h-8 px-3 text-xs font-bold border-amber-400 text-amber-800 dark:text-amber-300 hover:bg-amber-100/60 dark:hover:bg-amber-950/60 cursor-pointer shadow-2xs gap-1.5 shrink-0 whitespace-nowrap"
                            >
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                              <span>Lập biên bản hỏng</span>
                            </Button>
                          </div>

                          {/* 3. Không tìm thấy sách */}
                          <div className="p-3 rounded-xl border border-red-500/30 bg-red-50/40 dark:bg-red-950/20 hover:border-red-500 hover:bg-red-50/70 dark:hover:bg-red-950/40 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex items-center gap-1.5 text-red-800 dark:text-red-300 font-bold text-xs">
                                <XCircle className="w-4 h-4 text-red-600 shrink-0" />
                                <span>3. Không thấy trong hòm</span>
                              </div>
                              <p className="text-[11px] text-red-900/80 dark:text-red-300/80 leading-snug">
                                Mở hòm thực tế không có sách. Giữ nguyên trạng thái ĐANG MƯỢN để rà soát camera.
                              </p>
                            </div>
                            <Button
                              size="sm"
                              variant="destructive"
                              disabled={submittingAction}
                              onClick={() => {
                                confirm({
                                  title: "Cảnh báo sai lệch: Không tìm thấy sách trong hòm 24/7",
                                  description: `Xác nhận báo KHÔNG TÌM THẤY cuốn "${currentPendingRecord.book_title}" trong hòm? Phiếu mượn sẽ hoàn tác về ĐANG MƯỢN để đối chiếu camera và cảnh báo cho độc giả ${currentPendingRecord.reader_name}.`,
                                  confirmText: "Xác nhận báo thiếu",
                                  cancelText: "Hủy",
                                  variant: "destructive",
                                  onConfirm: () => handleAuditAction(currentPendingRecord.record_id, "report_missing"),
                                });
                              }}
                              className="w-full sm:w-44 h-8 px-3 text-xs font-bold cursor-pointer shadow-2xs gap-1.5 shrink-0 whitespace-nowrap"
                            >
                              <AlertOctagon className="w-3.5 h-3.5 shrink-0" />
                              <span>Báo thiếu sách</span>
                            </Button>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )
            )}

            {/* ------------------------------------------------------ */}
            {/* TAB 2: QUẢN LÝ SỰ CỐ THIẾU SÁCH (MISSING INCIDENTS)     */}
            {/* ------------------------------------------------------ */}
            {activeTab === "missing" && (
              filteredMissingItems.length === 0 ? (
                <div className="flex-1 py-14 flex flex-col items-center justify-center text-center p-6 space-y-3">
                  <div className="w-14 h-14 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shadow-xs">
                    <CheckCircle2 className="w-7 h-7 stroke-[1.5]" />
                  </div>
                  <div className="space-y-1 max-w-sm">
                    <h4 className="text-sm font-bold text-foreground">
                      {searchTerm ? "Không tìm thấy sự cố thiếu sách nào" : "Không có sự cố thiếu sách nào cần xử lý!"}
                    </h4>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {searchTerm
                        ? "Vui lòng kiểm tra lại từ khóa tìm kiếm theo tên sách hoặc mã QR."
                        : "Toàn bộ các ca gửi sách vào Hòm 24/7 đều khớp thực tế, không có sự cố thất lạc hay sai lệch nào đang tồn đọng."}
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  {/* Cột trái: Danh sách các sự cố thiếu sách */}
                  <div className={`w-full md:w-72 lg:w-80 border-b md:border-b-0 md:border-r border-border flex flex-col shrink-0 bg-muted/20 ${
                    filteredMissingItems.length === 1 ? "hidden md:flex" : "flex"
                  }`}>
                    <div className="px-3 py-2 border-b border-border bg-red-50/60 dark:bg-red-950/30 flex items-center justify-between text-xs font-semibold text-red-900 dark:text-red-300">
                      <span className="flex items-center gap-1.5">
                        <AlertOctagon className="w-3.5 h-3.5 text-red-600" />
                        Danh sách sự cố ({filteredMissingItems.length})
                      </span>
                      <span className="text-[10px] font-mono">Bấm xem</span>
                    </div>

                    <div className="overflow-y-auto flex-1 divide-y divide-border/60 max-h-48 md:max-h-none">
                      {filteredMissingItems.map((item) => {
                        const isSelected = item.record_id === currentMissingRecord?.record_id;
                        const proofCount = parseProofImages(item.drop_box_proof_image).length;

                        return (
                          <div
                            key={item.record_id}
                            onClick={() => setSelectedMissingId(item.record_id)}
                            className={`p-3 text-xs cursor-pointer transition-all select-none flex items-start gap-2.5 ${
                              isSelected
                                ? "bg-red-50/90 dark:bg-red-950/50 border-l-4 border-l-red-600 shadow-2xs"
                                : "hover:bg-muted/50 border-l-4 border-l-transparent"
                            }`}
                          >
                            <div className="w-9 h-12 rounded bg-muted/60 border border-border overflow-hidden shrink-0 flex items-center justify-center">
                              {item.cover_image ? (
                                <img src={item.cover_image} alt="" className="w-full h-full object-cover" />
                              ) : (
                                <BookOpen className="w-4 h-4 text-muted-foreground" />
                              )}
                            </div>

                            <div className="min-w-0 flex-1 space-y-1">
                              <p className="font-semibold text-foreground truncate text-xs leading-snug">
                                {item.book_title}
                              </p>
                              <p className="text-[10px] font-mono text-red-700 dark:text-red-400 font-bold truncate">
                                {item.copy_qr}
                              </p>
                              <div className="flex items-center justify-between gap-1 pt-0.5">
                                <span className="text-[10px] text-muted-foreground truncate">
                                  {item.reader_name}
                                </span>
                                <Badge variant="destructive" className="text-[9px] px-1 py-0 h-4">
                                  Thiếu sách
                                </Badge>
                              </div>
                              <p className="text-[9px] text-muted-foreground truncate">
                                Báo thiếu: {item.drop_box_audited_at ? new Date(item.drop_box_audited_at).toLocaleDateString("vi-VN") : "N/A"}
                              </p>
                            </div>

                            <ChevronRight className={`w-3.5 h-3.5 shrink-0 self-center text-muted-foreground transition-transform ${
                              isSelected ? "text-red-600 translate-x-0.5" : "opacity-40"
                            }`} />
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Cột phải: Chi tiết sự cố thiếu sách & Công cụ giải quyết sự cố */}
                  {currentMissingRecord && (
                    <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
                      
                      {/* Banner Cảnh Báo Sự Cố */}
                      <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-800 text-xs space-y-2">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2 font-bold text-red-900 dark:text-red-200">
                            <AlertOctagon className="w-4 h-4 text-red-600 shrink-0" />
                            <span>Sự Cố Thiếu Sách Trong Hòm 24/7 (Đang Xử Lý)</span>
                          </div>
                          <Badge variant="destructive" className="text-[10px]">
                            Trạng thái: Đang Mượn (Chưa Nhập Kho)
                          </Badge>
                        </div>
                        <p className="text-[11px] text-red-800 dark:text-red-300 leading-relaxed">
                          Độc giả đã thao tác gửi trên ứng dụng nhưng Thủ thư kiểm tra thực tế trong hòm không thấy sách. Phiếu mượn được giữ nguyên để trích xuất camera hoặc đối chiếu trực tiếp với bạn đọc.
                        </p>
                      </div>

                      {/* Nhóm A: Thông tin sách & Độc giả */}
                      <div className="rounded-xl border border-border bg-card p-3.5 shadow-2xs space-y-3">
                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0">
                            <div className="w-14 h-20 rounded-lg bg-muted/60 border border-border overflow-hidden shrink-0 flex items-center justify-center shadow-xs">
                              {currentMissingRecord.cover_image ? (
                                <img src={currentMissingRecord.cover_image} alt="" className="w-full h-full object-cover" />
                              ) : (
                                <BookOpen className="w-6 h-6 text-muted-foreground" />
                              )}
                            </div>
                            <div className="min-w-0 space-y-1">
                              <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                                Thông tin ấn phẩm báo thiếu
                              </span>
                              <h3 className="font-bold text-sm sm:text-base text-foreground leading-snug">
                                {currentMissingRecord.book_title}
                              </h3>
                              <div className="flex flex-wrap items-center gap-2 text-xs font-mono pt-0.5">
                                <span className="bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800 px-2 py-0.5 rounded-md font-bold text-[11px]">
                                  Mã: {currentMissingRecord.copy_qr}
                                </span>
                                <span className="text-muted-foreground text-[11px] flex items-center gap-1">
                                  <MapPin className="w-3 h-3 text-slate-500" />
                                  {currentMissingRecord.book_location || "Khu vực kho chính"}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="rounded-lg bg-muted/40 border border-border p-2.5 sm:text-right shrink-0 space-y-0.5">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground block">
                              Độc giả liên quan
                            </span>
                            <p className="font-bold text-xs text-foreground flex sm:justify-end items-center gap-1">
                              <User className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                              <span>{currentMissingRecord.reader_name}</span>
                            </p>
                            <p className="text-[10px] font-mono text-muted-foreground">
                              Mã thẻ: <strong>{currentMissingRecord.card_number}</strong>
                            </p>
                            {currentMissingRecord.reader_phone && (
                              <p className="text-[10px] text-muted-foreground font-mono">
                                SĐT: {currentMissingRecord.reader_phone}
                              </p>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Nhóm B: Dòng thời gian phát hiện & Ảnh minh chứng ban đầu */}
                      <div className="rounded-xl border border-border bg-card p-3.5 shadow-2xs space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs border-b border-border pb-2.5">
                          <div className="space-y-0.5">
                            <span className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider block">
                              Độc giả thao tác gửi vào hòm:
                            </span>
                            <p className="font-mono font-semibold text-foreground">
                              {currentMissingRecord.drop_box_at ? new Date(currentMissingRecord.drop_box_at).toLocaleString("vi-VN") : "N/A"}
                            </p>
                          </div>
                          <div className="space-y-0.5 sm:text-right">
                            <span className="text-[10px] text-muted-foreground font-semibold uppercase tracking-wider block">
                              Thủ thư phát hiện thiếu sách:
                            </span>
                            <p className="font-mono font-bold text-red-600 dark:text-red-400">
                              {currentMissingRecord.drop_box_audited_by_name || "Thủ thư trực ca"}
                              {currentMissingRecord.drop_box_audited_at ? ` (${new Date(currentMissingRecord.drop_box_audited_at).toLocaleString("vi-VN")})` : ""}
                            </p>
                          </div>
                        </div>

                        {/* Thư viện ảnh minh chứng do độc giả tải lên */}
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1">
                              <ImageIcon className="w-3.5 h-3.5 text-sky-600" />
                              Ảnh minh chứng do độc giả chụp lúc gửi ({currentProofList.length} ảnh):
                            </span>
                            <span className="text-[10px] text-muted-foreground">Bấm để soi kỹ khe hòm</span>
                          </div>

                          {currentProofList.length > 0 ? (
                            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 pt-1">
                              {currentProofList.map((url: string, pIdx: number) => (
                                <div
                                  key={pIdx}
                                  onClick={() =>
                                    setPreviewProofImg({
                                      url,
                                      title: `${currentMissingRecord.book_title} (Ảnh minh chứng #${pIdx + 1})`,
                                      reader: `${currentMissingRecord.reader_name} (${currentMissingRecord.card_number})`,
                                      time: currentMissingRecord.drop_box_at ? new Date(currentMissingRecord.drop_box_at).toLocaleString("vi-VN") : undefined,
                                    })
                                  }
                                  className="group relative rounded-lg overflow-hidden border border-border bg-slate-900 aspect-video cursor-pointer shadow-2xs hover:border-sky-400 transition-colors"
                                >
                                  <img
                                    src={url}
                                    alt={`Ảnh minh chứng #${pIdx + 1}`}
                                    className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                                  />
                                  <div className="absolute top-1 left-1 bg-black/70 text-white text-[9px] font-mono px-1 py-0.5 rounded font-bold">
                                    #{pIdx + 1}
                                  </div>
                                  <div className="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                                    <ZoomIn className="w-4 h-4 text-white" />
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div className="p-2 rounded-lg bg-muted/40 border text-center text-xs text-muted-foreground">
                              Không có ảnh minh chứng gửi kèm.
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Nhóm C: Nhật ký ghi chú & Tiến trình xác minh camera */}
                      <div className="rounded-xl border border-border bg-card p-3.5 shadow-2xs space-y-3">
                        <div className="flex items-center justify-between pb-1 border-b border-border">
                          <span className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                            <History className="w-3.5 h-3.5 text-sky-600" />
                            Nhật ký ghi chú & Tiến trình xác minh
                          </span>
                          <span className="text-[10px] text-muted-foreground font-mono">Audit Trail</span>
                        </div>

                        {/* Nội dung ghi chú hiện tại */}
                        <div className="p-3 rounded-lg bg-muted/30 border border-border text-xs whitespace-pre-wrap font-mono leading-relaxed text-foreground max-h-36 overflow-y-auto">
                          {currentMissingRecord.drop_box_audit_note || "Chưa có ghi chú tiến độ xác minh."}
                        </div>

                        {/* Ô thêm ghi chú tiến độ mới */}
                        <div className="space-y-1.5 pt-1">
                          <label className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1">
                            <MessageSquare className="w-3.5 h-3.5 text-sky-600" />
                            Ghi thêm tiến trình (VD: Đã rà camera lúc 21h, đã gọi điện cho độc giả...):
                          </label>
                          <div className="flex gap-2">
                            <Input
                              placeholder="Nhập tiến độ xác minh mới..."
                              value={newProgressNote}
                              onChange={(e) => setNewProgressNote(e.target.value)}
                              className="text-xs h-8 bg-background"
                            />
                            <Button
                              size="sm"
                              disabled={savingNote || !newProgressNote.trim()}
                              onClick={async () => {
                                setSavingNote(true);
                                await handleResolveMissing(currentMissingRecord.record_id, "add_note", newProgressNote);
                                setSavingNote(false);
                              }}
                              className="h-8 text-xs font-semibold shrink-0 gap-1 bg-sky-600 hover:bg-sky-700 text-white cursor-pointer"
                            >
                              <FileText className="w-3.5 h-3.5" />
                              Lưu tiến độ
                            </Button>
                          </div>
                        </div>
                      </div>

                      {/* Nhóm D: 2 Quyết Định Kết Thúc Xử Lý Sự Cố */}
                      <div className="rounded-xl border border-border bg-card p-3.5 space-y-3 shadow-2xs">
                        <div className="flex items-center justify-between pb-1 border-b border-border">
                          <span className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                            <Sparkles className="w-3.5 h-3.5 text-sky-600" />
                            Kết luận xử lý dứt điểm sự cố
                          </span>
                          <span className="text-[10px] text-muted-foreground">Chọn khi đã có kết quả điều tra</span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {/* 1. Đã tìm thấy sách nguyên vẹn */}
                          <div className="p-3 rounded-xl border-2 border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-950/20 hover:border-emerald-500 hover:bg-emerald-50/80 dark:hover:bg-emerald-950/40 transition-all flex flex-col justify-between space-y-2.5">
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5 text-emerald-800 dark:text-emerald-300 font-bold text-xs">
                                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                                <span>Đã tìm thấy sách (Nguyên vẹn)</span>
                              </div>
                              <p className="text-[11px] text-emerald-900/80 dark:text-emerald-300/80 leading-relaxed">
                                Đã tìm thấy sách rơi sau khe hòm hoặc trên kệ. Hoàn tất thủ tục trả sách, nhập kho và gỡ cảnh báo cho độc giả.
                              </p>
                            </div>
                            <Button
                              size="sm"
                              disabled={submittingAction}
                              onClick={() => {
                                confirm({
                                  title: "Xác nhận đã tìm thấy sách & Hoàn tất trả",
                                  description: `Xác nhận đã tìm thấy cuốn "${currentMissingRecord.book_title}" (Mã: ${currentMissingRecord.copy_qr})? Hệ thống sẽ hoàn tất thủ tục trả sách, nhập lại kho và gửi thông báo xác nhận cho độc giả ${currentMissingRecord.reader_name}.`,
                                  confirmText: "Xác nhận tìm thấy & Nhập kho",
                                  cancelText: "Hủy",
                                  variant: "default",
                                  onConfirm: () => handleResolveMissing(currentMissingRecord.record_id, "found_intact", "Đã tìm thấy sách sau xác minh camera/kiểm kho"),
                                });
                              }}
                              className="w-full h-8 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer shadow-2xs gap-1.5"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Tìm thấy sách & Nhập kho
                            </Button>
                          </div>

                          {/* 2. Xác nhận mất sách / Lập biên bản hiện vật */}
                          <div className="p-3 rounded-xl border-2 border-red-500/40 bg-red-50/50 dark:bg-red-950/20 hover:border-red-500 hover:bg-red-50/80 dark:hover:bg-red-950/40 transition-all flex flex-col justify-between space-y-2.5">
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5 text-red-800 dark:text-red-300 font-bold text-xs">
                                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                                <span>Xác nhận mất sách / Chuyển vi phạm</span>
                              </div>
                              <p className="text-[11px] text-red-900/80 dark:text-red-300/80 leading-relaxed">
                                Độc giả xác nhận làm mất hoặc trích xuất camera không có sách. Chuyển sang biên bản yêu cầu nộp sách thay thế.
                              </p>
                            </div>
                            <Button
                              size="sm"
                              variant="destructive"
                              disabled={submittingAction}
                              onClick={() => {
                                setSelectedRecordForDamage(currentMissingRecord);
                                setDamageSeverity("lost");
                                setDamageNote("Xác nhận mất sách sau xác minh đối soát Hòm 24/7 (không tìm thấy trong hòm)");
                                setRemediationAction("Nộp sách thay thế cùng nhan đề hoặc ấn bản tương đương theo quy định thư viện");
                                setDamageDialogOpen(true);
                              }}
                              className="w-full h-8 text-xs font-bold cursor-pointer shadow-2xs gap-1.5"
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              Lập biên bản mất sách
                            </Button>
                          </div>
                        </div>
                      </div>

                    </div>
                  )}
                </>
              )
            )}
          </div>

          {/* ======================================================== */}
          {/* 4. FOOTER CỐ ĐỊNH Ở ĐÁY MODAL                            */}
          {/* ======================================================== */}
          <DialogFooter className="px-4 py-2.5 bg-slate-50 dark:bg-slate-900 border-t border-border flex items-center justify-between text-xs text-muted-foreground shrink-0">
            <span className="font-medium">
              {activeTab === "pending"
                ? `Hàng đợi kiểm đếm: ${dropItems.length} cuốn chờ xử lý`
                : `Hồ sơ sự cố: ${missingItems.length} ca thiếu sách đang theo dõi`}
            </span>
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)} className="h-8 text-xs">
              Đóng cửa sổ
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ======================================================== */}
      {/* SUB DIALOG: LẬP BIÊN BẢN HƯ HỎNG / MẤT SÁCH (HIỆN VẬT)    */}
      {/* ======================================================== */}
      <Dialog open={damageDialogOpen} onOpenChange={setDamageDialogOpen}>
        <DialogContent className="max-w-md p-4 sm:p-5">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-amber-900 dark:text-amber-200 flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-amber-600" />
              Biên Bản Hư Hỏng / Mất Sách (Hòm 24/7)
            </DialogTitle>
            <DialogDescription className="text-xs">
              Lập biên bản hiện trạng cho độc giả: <strong>{selectedRecordForDamage?.reader_name}</strong> («{selectedRecordForDamage?.book_title}»). Quyền mượn sẽ tạm ngưng cho đến khi thủ thư nghiệm thu khắc phục.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 text-xs">
            <div className="space-y-1.5">
              <label className="font-semibold text-foreground">Phân loại mức độ hư hại:</label>
              <select
                value={damageSeverity}
                onChange={(e) => {
                  const val = e.target.value as "minor" | "moderate" | "severe" | "lost";
                  setDamageSeverity(val);
                  if (val === "lost" || val === "severe") {
                    setRemediationAction("Nộp sách thay thế cùng nhan đề hoặc ấn bản tương đương theo quy định thư viện");
                  } else {
                    setRemediationAction("Khắc phục / Phục hồi nguyên trạng sách dưới sự hướng dẫn của thủ thư");
                  }
                }}
                className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium"
              >
                <option value="minor">Nhẹ (Quăn mép, vết ố nhỏ, rách viền nhỏ)</option>
                <option value="moderate">Trung bình (Rách bìa, ướt trang, viết vẽ)</option>
                <option value="severe">Nặng (Mất trang, hư hại nặng cần thay thế)</option>
                <option value="lost">Mất / Không thể phục hồi (Cần nộp sách thay thế)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="font-semibold text-foreground">Ghi chú hiện trạng thực tế:</label>
              <Textarea
                value={damageNote}
                onChange={(e) => setDamageNote(e.target.value)}
                placeholder="Ví dụ: Rách bìa sau 5cm, viết vẽ bậy trang 12, ướt góc..."
                className="text-xs h-20 resize-none"
              />
            </div>

            <div className="space-y-1.5">
              <label className="font-semibold text-foreground">Hướng khắc phục yêu cầu đối với độc giả:</label>
              <Input
                value={remediationAction}
                onChange={(e) => setRemediationAction(e.target.value)}
                placeholder="Ví dụ: Nộp sách thay thế cùng nhan đề..."
                className="text-xs h-8"
              />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="ghost" size="sm" onClick={() => setDamageDialogOpen(false)} className="h-8 text-xs">
              Hủy
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={submittingAction || !damageNote.trim()}
              onClick={() => {
                if (selectedRecordForDamage) {
                  if (activeTab === "missing") {
                    handleResolveMissing(selectedRecordForDamage.record_id, "confirm_lost", damageNote, damageSeverity, remediationAction);
                  } else {
                    handleAuditAction(selectedRecordForDamage.record_id, "report_damaged", damageNote, damageSeverity, remediationAction);
                  }
                }
              }}
              className="h-8 text-xs font-bold"
            >
              {submittingAction ? "Đang lập..." : "Lập biên bản & Tạm ngưng mượn"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ======================================================== */}
      {/* SUB DIALOG: XEM PHÓNG TO ẢNH MINH CHỨNG (LIGHTBOX)       */}
      {/* ======================================================== */}
      <Dialog open={Boolean(previewProofImg)} onOpenChange={(v) => !v && setPreviewProofImg(null)}>
        <DialogContent className="max-w-2xl p-4">
          <DialogHeader>
            <DialogTitle className="text-sm font-bold flex items-center gap-2">
              <ImageIcon className="w-4 h-4 text-sky-600" />
              Ảnh Minh Chứng Độc Giả Thả Hòm 24/7
            </DialogTitle>
            <DialogDescription className="text-xs truncate">
              Ấn phẩm: <strong>{previewProofImg?.title}</strong> • Độc giả: <strong>{previewProofImg?.reader}</strong>
              {previewProofImg?.time ? ` • Lúc: ${previewProofImg.time}` : ""}
            </DialogDescription>
          </DialogHeader>

          {previewProofImg && (
            <div className="rounded-xl overflow-hidden border bg-slate-950 flex items-center justify-center max-h-[65vh]">
              <img
                src={previewProofImg.url}
                alt="Ảnh minh chứng thả sách"
                className="max-h-[65vh] w-auto object-contain"
              />
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setPreviewProofImg(null)} className="h-8 text-xs">
              Đóng ảnh
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* SUB DIALOG: CAMERA QUÉT MÃ QR BẢN SAO SÁCH HÒM 24/7 */}
      <Dialog open={qrCameraOpen} onOpenChange={(o) => !o && handleCloseDropBoxCamera()}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <div className="flex items-center justify-between pr-6">
              <DialogTitle className="text-base font-bold flex items-center gap-2">
                <Camera className="h-4 w-4 text-sky-700" />
                Quét Mã QR Sách (Hòm 24/7)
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
              Đưa mã QR/Barcode trên gáy sách vào khung hình, hoặc tắt camera để tải ảnh mã QR từ máy tính.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col items-center justify-center p-1">
            <div className="relative w-full h-64 rounded-xl overflow-hidden bg-black flex items-center justify-center border border-border">
              <div id="dropbox-audit-qr-camera" className={`w-full h-full ${isCameraRunning ? "block" : "hidden"}`} />
              {!isCameraRunning && (
                <div className="flex flex-col items-center justify-center text-center p-5 space-y-2.5 text-slate-300">
                  <Camera className="h-8 w-8 text-slate-400" />
                  <p className="text-xs font-semibold text-white">Camera hiện đang tắt</p>
                  <Button
                    type="button"
                    size="sm"
                    onClick={startDropBoxCamera}
                    className="gap-1.5 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                  >
                    <Camera className="h-3.5 w-3.5" /> Bật Camera
                  </Button>
                </div>
              )}
            </div>
            <div id="dropbox-audit-qr-file-temp" className="hidden" />
            <input
              ref={qrFileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleQrImageUpload}
            />
          </div>
          <DialogFooter className="flex flex-wrap items-center justify-between sm:justify-between gap-2 w-full">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant={isCameraRunning ? "destructive" : "default"}
                size="sm"
                onClick={isCameraRunning ? stopDropBoxCamera : startDropBoxCamera}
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
                onClick={() => qrFileInputRef.current?.click()}
                className="gap-1.5 text-xs font-semibold border-sky-400/60 text-sky-700 hover:bg-sky-50 cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" /> Tải ảnh QR từ máy
              </Button>
            </div>
            <Button variant="outline" size="sm" onClick={handleCloseDropBoxCamera} className="text-xs cursor-pointer">
              Đóng
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Electronic Return Slip modal if verified intact */}
      <ReturnSlipModal
        open={returnSlipOpen}
        onOpenChange={setReturnSlipOpen}
        slipData={issuedReturnSlip}
      />

      {ConfirmDialogComponent}
    </>
  );
}
export default BookDropAuditModal;
