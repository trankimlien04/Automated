import { useState, useEffect, useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import {
  FileSpreadsheet, Search, RefreshCw, Download, Filter,
  BookOpen, Calendar, Clock, AlertTriangle, CheckCircle2, Inbox, Image as ImageIcon, Eye, QrCode,
  AlertOctagon, User, Phone, MapPin, Check, History, MessageSquare, ArrowRight, ShieldCheck, XCircle
} from "lucide-react";
import * as XLSX from "xlsx";
import api from "@/services/api";
import { toast } from "sonner";
import { useConfirm } from "@/hooks/use-confirm";
import { BookDropAuditModal } from "@/components/book-drop-audit-modal";
import { ExitPassModal } from "@/components/exit-pass-modal";
import { ReturnSlipModal, type ReturnSlipData } from "@/components/return-slip-modal";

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

interface Transaction {
  id: number;
  borrow_date: string;
  due_date: string;
  return_date: string | null;
  status: string;
  renewal_count?: number;
  reader_name: string;
  card_number: string;
  reader_phone?: string;
  reader_status?: string;
  book_title: string;
  qr_code: string;
  pass_code?: string | null;
  return_slip_id?: number | null;
  return_slip_code?: string | null;
  return_slip_returned_at?: string | null;
  return_slip_drop_box_received_at?: string | null;
  return_condition?: "normal" | "damaged" | "lost" | string | null;
  return_condition_note?: string | null;
  cover_image?: string;
  processed_by_name?: string;
  fine_already_paid?: boolean | number;
  is_drop_box?: boolean | number;
  drop_box_at?: string | null;
  drop_box_status?: string | null;
  drop_box_audit_note?: string | null;
  drop_box_audited_at?: string | null;
  drop_box_audited_by_name?: string | null;
  drop_box_proof_image?: string | null;
  return_method?: "drop_box" | "counter" | null;
  return_channel?: string | null;
  audit_by_name?: string | null;
}

type StatusFilterType =
  | "all"
  | "borrowing"
  | "overdue"
  | "returned"
  | "drop_box"
  | "missing_drop_box"
  | "slips"
  | "return_slips";

export function CirculationHistoryView() {
  const { confirm, ConfirmDialogComponent } = useConfirm();
  const [history, setHistory] = useState<Transaction[]>([]);
  const [borrowSlips, setBorrowSlips] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilterType>("all");
  const [bookDropModalOpen, setBookDropModalOpen] = useState(false);
  const [bookDropInitialTab, setBookDropInitialTab] = useState<"pending" | "missing">("pending");
  const [previewProofImg, setPreviewProofImg] = useState<{ url: string; urls?: string[]; title: string; reader: string; time?: string } | null>(null);
  const [selectedSlip, setSelectedSlip] = useState<any>(null);
  const [slipModalOpen, setSlipModalOpen] = useState(false);
  const [selectedReturnSlip, setSelectedReturnSlip] = useState<ReturnSlipData | null>(null);
  const [returnSlipModalOpen, setReturnSlipModalOpen] = useState(false);

  // Trạng thái hộp thoại xử lý sự cố thiếu sách
  const [selectedIncident, setSelectedIncident] = useState<Transaction | null>(null);
  const [incidentModalOpen, setIncidentModalOpen] = useState(false);
  const [incidentProgressNote, setIncidentProgressNote] = useState("");
  const [savingIncidentNote, setSavingIncidentNote] = useState(false);
  const [submittingResolution, setSubmittingResolution] = useState(false);
  const [confirmLostDialogOpen, setConfirmLostDialogOpen] = useState(false);
  const [lostRemediationAction, setLostRemediationAction] = useState("Nộp sách thay thế cùng nhan đề hoặc ấn bản tương đương theo quy định thư viện");

  const formatViDate = (val?: string | null) => {
    if (!val) return "—";
    if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(val.trim())) return val.trim();
    const d = new Date(val);
    if (isNaN(d.getTime())) return val;
    return d.toLocaleDateString("vi-VN");
  };

  const fetchRecords = async () => {
    try {
      setLoading(true);
      const [res, slipsRes] = await Promise.all([
        api.get("/borrow/records"),
        api.get("/borrow/exit-passes/active-list").catch(() => ({ data: [] }))
      ]);

      const rawRecords: Transaction[] = Array.isArray(res.data) ? res.data : [];
      const rawSlips: any[] = Array.isArray(slipsRes.data) ? slipsRes.data : [];

      // 1. Loại bỏ bản ghi mượn trùng ID (tránh hiện lặp dòng khi có nhiều biên bản vi phạm)
      const recordMap = new Map<number, Transaction>();
      for (const r of rawRecords) {
        if (!recordMap.has(r.id)) {
          recordMap.set(r.id, r);
        } else {
          const existing = recordMap.get(r.id)!;
          if (r.fine_already_paid && !existing.fine_already_paid) {
            recordMap.set(r.id, r);
          }
        }
      }
      const uniqueRecords = Array.from(recordMap.values());

      // Chuẩn hóa danh sách phiếu mượn chính thức hiện có
      const normalizedSlips = rawSlips.map((s: any) => ({
        ...s,
        pass_code: (s.pass_code || "").replace(/^PASS-EXP-/i, "PM-BRW-"),
        items: Array.isArray(s.items) ? s.items : []
      }));

      // 2. Gắn mỗi bản ghi mượn với Phiếu mượn chính thức (hoặc tự gom nhóm theo độc giả + ngày mượn)
      const synthesizedGroups = new Map<string, any>();

      const enrichedRecords = uniqueRecords.map((r) => {
        const existingCode = r.pass_code ? r.pass_code.replace(/^PASS-EXP-/i, "PM-BRW-") : null;
        if (existingCode) {
          return { ...r, pass_code: existingCode };
        }

        const matchedSlip =
          normalizedSlips.find(
            (s) =>
              s.card_number === r.card_number &&
              s.items.some((it: any) => (it.qr_code || it.copy_qr_code || it.copyQr) === r.qr_code) &&
              Math.abs(new Date(s.created_at || r.borrow_date).getTime() - new Date(r.borrow_date).getTime()) < 72 * 3600 * 1000
          ) ||
          normalizedSlips.find(
            (s) =>
              s.card_number === r.card_number &&
              s.items.some((it: any) => (it.qr_code || it.copy_qr_code || it.copyQr) === r.qr_code)
          );

        if (matchedSlip?.pass_code) {
          return { ...r, pass_code: matchedSlip.pass_code };
        }

        const dayStr = new Date(r.borrow_date).toISOString().slice(0, 10);
        const groupKey = `${r.card_number}_${dayStr}`;
        if (!synthesizedGroups.has(groupKey)) {
          const suffix = (r.card_number || "").replace(/\D/g, "").replace(/^0+/, "") || String(r.id);
          const synthCode = `PM-BRW-${String(r.id).padStart(4, "0")}-${suffix}`;
          synthesizedGroups.set(groupKey, {
            id: `synth-${r.id}`,
            pass_code: synthCode,
            reader_name: r.reader_name,
            card_number: r.card_number,
            reader_phone: r.reader_phone,
            reader_status: r.reader_status,
            created_at: r.borrow_date,
            borrowDate: formatViDate(r.borrow_date),
            dueDate: formatViDate(r.due_date),
            librarianName: r.processed_by_name || "Trần Thủ Thư",
            status: r.status === "returned" ? "used" : "active",
            book_count: 0,
            items: []
          });
        }
        const grp = synthesizedGroups.get(groupKey)!;
        if (!grp.items.some((it: any) => it.qr_code === r.qr_code)) {
          grp.items.push({
            title: r.book_title,
            book_title: r.book_title,
            qr_code: r.qr_code,
            copyQr: r.qr_code,
            cover_image: r.cover_image,
            borrowDate: formatViDate(r.borrow_date),
            dueDate: formatViDate(r.due_date),
            librarianName: r.processed_by_name || "Trần Thủ Thư"
          });
          grp.book_count = grp.items.length;
        }
        return { ...r, pass_code: grp.pass_code };
      });

      // Gộp phiếu chính thức và nhóm tổng hợp, tránh trùng mã phiếu (pass_code)
      const mergedSlipsMap = new Map<string, any>();
      for (const s of normalizedSlips) {
        if (s.pass_code) mergedSlipsMap.set(s.pass_code, s);
      }
      for (const [, s] of synthesizedGroups.entries()) {
        if (!mergedSlipsMap.has(s.pass_code)) {
          mergedSlipsMap.set(s.pass_code, s);
        }
      }
      const allSlips = Array.from(mergedSlipsMap.values()).sort(
        (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
      );

      setHistory(enrichedRecords);
      setBorrowSlips(allSlips);
    } catch (e) {
      toast.error("Không thể tải sổ lưu thông mượn trả");
    } finally {
      setLoading(false);
    }
  };

  const handleOpenSlipByCode = async (passCode: string, fallbackItem?: Transaction) => {
    const existing = borrowSlips.find(s => s.pass_code === passCode);
    if (existing) {
      setSelectedSlip(existing);
      setSlipModalOpen(true);
      return;
    }
    if (fallbackItem) {
      const sameSlipItems = history.filter(h => h.pass_code === passCode);
      const itemsList = (sameSlipItems.length > 0 ? sameSlipItems : [fallbackItem]).map(h => ({
        title: h.book_title,
        book_title: h.book_title,
        qr_code: h.qr_code,
        copyQr: h.qr_code,
        cover_image: h.cover_image,
        borrowDate: formatViDate(h.borrow_date),
        dueDate: formatViDate(h.due_date),
        librarianName: h.processed_by_name || "Trần Thủ Thư"
      }));
      setSelectedSlip({
        pass_code: passCode,
        reader_name: fallbackItem.reader_name,
        card_number: fallbackItem.card_number,
        reader_phone: fallbackItem.reader_phone,
        reader_status: fallbackItem.reader_status,
        created_at: fallbackItem.borrow_date,
        borrowDate: formatViDate(fallbackItem.borrow_date),
        dueDate: formatViDate(fallbackItem.due_date),
        librarianName: fallbackItem.processed_by_name || "Trần Thủ Thư",
        book_count: itemsList.length,
        items: itemsList
      });
      setSlipModalOpen(true);
      return;
    }
    try {
      const res = await api.post("/borrow/exit-passes/verify", { passCode });
      if (res.data?.pass) {
        setSelectedSlip(res.data.pass);
        setSlipModalOpen(true);
      } else {
        toast.warning(res.data?.message || `Không tìm thấy Phiếu mượn [${passCode}]`);
      }
    } catch (err: any) {
      toast.error(err.response?.data?.message || `Không tìm thấy Phiếu mượn [${passCode}]`);
    }
  };

  const handleOpenReturnSlipByCode = async (returnCode: string) => {
    try {
      const res = await api.get(`/borrow/return-slips/${encodeURIComponent(returnCode.trim())}`);
      if (res.data) {
        setSelectedReturnSlip(res.data);
        setReturnSlipModalOpen(true);
      }
    } catch (err: any) {
      toast.error(err.response?.data?.message || `Không tìm thấy Phiếu trả [${returnCode}]`);
    }
  };

  useEffect(() => {
    fetchRecords();
  }, []);

  const getDueStatus = (dueDateStr: string, status: string, fineAlreadyPaid?: boolean | number, isDropBox?: boolean | number, dropBoxStatus?: string | null) => {
    if (dropBoxStatus === "missing") {
      return { isOverdue: true, label: "🚨 Báo thiếu trong Hòm 24/7", color: "bg-rose-500/15 text-rose-700 dark:text-rose-400 border-rose-500/40 font-bold" };
    }
    if (status === "returned_drop_box" || (isDropBox && dropBoxStatus === "pending_audit")) {
      return { isOverdue: false, label: "Hòm 24/7 (Chờ kiểm kê)", color: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-400/50 font-bold" };
    }
    if (status === "returned") {
      if (isDropBox) {
        return { isOverdue: false, label: "Đã trả (Hòm 24/7)", color: "bg-teal-500/10 text-teal-700 dark:text-teal-300 border-teal-500/30 font-semibold" };
      }
      return { isOverdue: false, label: "Đã trả tại quầy", color: "bg-emerald-500/10 text-emerald-600 border-emerald-500/30" };
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const due = new Date(dueDateStr);
    due.setHours(0, 0, 0, 0);
    const diff = Math.ceil((due.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

    if (diff < 0) {
      return { isOverdue: true, label: `Quá hạn ${Math.abs(diff)} ngày`, color: "bg-destructive/15 text-destructive border-destructive/30 font-medium" };
    }
    if (diff === 0) {
      return { isOverdue: false, label: "Đến hạn hôm nay", color: "bg-amber-500/15 text-amber-600 border-amber-500/30" };
    }
    return { isOverdue: false, label: `Còn ${diff} ngày`, color: "bg-sky-500/10 text-sky-600 border-sky-500/30" };
  };

  const isItemBorrowingNormal = (item: Transaction) => {
    const dueInfo = getDueStatus(item.due_date, item.status, item.fine_already_paid, item.is_drop_box, item.drop_box_status);
    return item.status === "borrowing" && !dueInfo.isOverdue && item.drop_box_status !== "missing";
  };

  const isItemOverdue = (item: Transaction) => {
    const dueInfo = getDueStatus(item.due_date, item.status, item.fine_already_paid, item.is_drop_box, item.drop_box_status);
    return item.status === "borrowing" && dueInfo.isOverdue && item.drop_box_status !== "missing";
  };

  const isItemReturnedCounter = (item: Transaction) => {
    return item.status === "returned" && !item.is_drop_box;
  };

  const isItemDropBox = (item: Transaction) => {
    return Boolean(item.is_drop_box || item.status === "returned_drop_box" || item.drop_box_status === "missing");
  };

  const isItemMissingDropBox = (item: Transaction) => {
    return item.drop_box_status === "missing";
  };

  const filteredHistory = useMemo(() => {
    return history.filter(item => {
      const q = searchTerm.toLowerCase();
      const matchSearch =
        !searchTerm.trim() ||
        item.book_title?.toLowerCase().includes(q) ||
        item.reader_name?.toLowerCase().includes(q) ||
        item.card_number?.toLowerCase().includes(q) ||
        item.qr_code?.toLowerCase().includes(q) ||
        item.pass_code?.toLowerCase().includes(q) ||
        item.return_slip_code?.toLowerCase().includes(q) ||
        item.drop_box_audit_note?.toLowerCase().includes(q);

      if (!matchSearch) return false;

      if (statusFilter === "borrowing") return isItemBorrowingNormal(item);
      if (statusFilter === "overdue") return isItemOverdue(item);
      if (statusFilter === "returned") return isItemReturnedCounter(item);
      if (statusFilter === "drop_box") return isItemDropBox(item);
      if (statusFilter === "missing_drop_box") return isItemMissingDropBox(item);
      return true;
    });
  }, [history, searchTerm, statusFilter]);

  const handleSaveIncidentNote = async () => {
    if (!selectedIncident || !incidentProgressNote.trim()) {
      toast.warning("Vui lòng nhập nội dung ghi chú tiến trình xác minh");
      return;
    }
    setSavingIncidentNote(true);
    try {
      const res = await api.post("/borrow/drop-box-missing/resolve", {
        recordId: selectedIncident.id,
        resolutionType: "add_note",
        note: incidentProgressNote.trim()
      });
      toast.success(res.data.message || "Đã lưu ghi chú tiến trình điều tra!");
      setIncidentProgressNote("");
      if (res.data?.auditNote) {
        setSelectedIncident(prev => prev ? { ...prev, drop_box_audit_note: res.data.auditNote } : null);
      }
      fetchRecords();
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Không thể lưu ghi chú");
    } finally {
      setSavingIncidentNote(false);
    }
  };

  const handleResolveFoundIntact = async (item: Transaction) => {
    confirm({
      title: "Xác nhận tìm thấy sách & Nhập kho?",
      description: (
        <div className="space-y-2 text-xs">
          <p>
            Bạn đang xác nhận đã tìm thấy cuốn sách <strong>"{item.book_title}"</strong> ({item.qr_code}) sau khi đối soát hoặc rà soát camera.
          </p>
          <p className="text-muted-foreground">
            Hệ thống sẽ hoàn tất thủ tục trả sách, chuyển bản sao sách về trạng thái <strong>Sẵn sàng phục vụ</strong> và phát hành <strong>Phiếu Trả Sách Điện Tử</strong> chính thức.
          </p>
        </div>
      ),
      confirmText: "Xác nhận & Nhập kho",
      cancelText: "Hủy bỏ",
      variant: "default",
      onConfirm: async () => {
        setSubmittingResolution(true);
        try {
          const res = await api.post("/borrow/drop-box-missing/resolve", {
            recordId: item.id,
            resolutionType: "found_intact",
            note: incidentProgressNote.trim() || undefined
          });
          toast.success(res.data.message || "Đã xác nhận tìm thấy sách và hoàn tất trả sách!");
          setIncidentModalOpen(false);
          setSelectedIncident(null);
          setIncidentProgressNote("");
          await fetchRecords();
          if (res.data?.returnSlip) {
            setSelectedReturnSlip(res.data.returnSlip);
            setReturnSlipModalOpen(true);
          }
        } catch (err: any) {
          toast.error(err.response?.data?.message || "Không thể xử lý hoàn tất trả sách");
        } finally {
          setSubmittingResolution(false);
        }
      }
    });
  };

  const handleResolveConfirmLost = async (item: Transaction) => {
    setSubmittingResolution(true);
    try {
      const res = await api.post("/borrow/drop-box-missing/resolve", {
        recordId: item.id,
        resolutionType: "confirm_lost",
        note: incidentProgressNote.trim() || "Xác nhận mất sách sau xác minh đối soát Hòm 24/7",
        severity: "lost",
        remediationAction: lostRemediationAction
      });
      toast.success(res.data.message || "Đã lập biên bản mất sách thành công!");
      setConfirmLostDialogOpen(false);
      setIncidentModalOpen(false);
      setSelectedIncident(null);
      setIncidentProgressNote("");
      await fetchRecords();
      if (res.data?.returnSlip) {
        setSelectedReturnSlip(res.data.returnSlip);
        setReturnSlipModalOpen(true);
      }
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Không thể lập biên bản mất sách");
    } finally {
      setSubmittingResolution(false);
    }
  };

  const filteredSlips = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return borrowSlips;
    return borrowSlips.filter((s: any) =>
      s.pass_code?.toLowerCase().includes(q) ||
      s.reader_name?.toLowerCase().includes(q) ||
      s.card_number?.toLowerCase().includes(q) ||
      s.items?.some((it: any) =>
        (it.title || it.book_title || "")?.toLowerCase().includes(q) ||
        (it.qr_code || it.copy_qr_code || "")?.toLowerCase().includes(q)
      )
    );
  }, [borrowSlips, searchTerm]);

  const groupedReturnSlips = useMemo(() => {
    const map = new Map<string, any>();
    for (const h of history) {
      if (!h.return_slip_code) continue;
      const code = h.return_slip_code;
      if (!map.has(code)) {
        map.set(code, {
          return_slip_code: code,
          reader_name: h.reader_name,
          card_number: h.card_number,
          return_channel: h.return_channel || (h.drop_box_at ? "drop_box_247" : "counter"),
          return_date: h.return_date || h.drop_box_at || h.borrow_date,
          librarian_name: h.audit_by_name || h.processed_by_name || "Trần Thủ Thư",
          items: [],
        });
      }
      const grp = map.get(code)!;
      grp.items.push({
        book_title: h.book_title,
        qr_code: h.qr_code,
        pass_code: h.pass_code,
        return_condition: h.return_condition,
      });
    }
    return Array.from(map.values()).sort(
      (a, b) => new Date(b.return_date || 0).getTime() - new Date(a.return_date || 0).getTime()
    );
  }, [history]);

  const filteredReturnSlips = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return groupedReturnSlips;
    return groupedReturnSlips.filter((s: any) =>
      s.return_slip_code?.toLowerCase().includes(q) ||
      s.reader_name?.toLowerCase().includes(q) ||
      s.card_number?.toLowerCase().includes(q) ||
      s.items?.some((it: any) =>
        (it.book_title || "").toLowerCase().includes(q) ||
        (it.qr_code || "").toLowerCase().includes(q) ||
        (it.pass_code || "").toLowerCase().includes(q)
      )
    );
  }, [groupedReturnSlips, searchTerm]);

  const handleExportExcel = () => {
    if (statusFilter === "slips") {
      if (filteredSlips.length === 0) {
        toast.warning("Không có dữ liệu Phiếu mượn để xuất file Excel!");
        return;
      }
      const exportData = filteredSlips.map((slip: any, idx: number) => ({
        STT: idx + 1,
        "Mã Phiếu Mượn": slip.pass_code,
        "Độc giả": slip.reader_name,
        "Mã thẻ": slip.card_number,
        "Số cuốn": slip.book_count || slip.items?.length || 1,
        "Danh sách sách": (slip.items || []).map((it: any) => `${it.title || it.book_title} (${it.qr_code || it.copy_qr_code})`).join("; "),
        "Ngày mượn": formatViDate(slip.borrowDate || slip.created_at),
        "Hạn trả (14 ngày)": formatViDate(slip.dueDate),
        "Thủ thư xác nhận": slip.librarianName || "Trần Thủ Thư"
      }));
      const ws = XLSX.utils.json_to_sheet(exportData);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "PhieuMuonDoiSoat");
      XLSX.writeFile(wb, `Phieu_Muon_Doi_Soat_${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast.success("Đã xuất danh sách Phiếu mượn đối soát ra file Excel!");
      return;
    }

    if (filteredHistory.length === 0) {
      toast.warning("Không có dữ liệu để xuất file Excel!");
      return;
    }
    const exportData = filteredHistory.map((item, idx) => ({
      STT: idx + 1,
      "Mã Phiếu Mượn": item.pass_code || "—",
      "Tên sách": item.book_title,
      "Mã bản sao QR": item.qr_code,
      "Độc giả": item.reader_name,
      "Mã thẻ": item.card_number,
      "SĐT": item.reader_phone || "—",
      "Ngày mượn": new Date(item.borrow_date).toLocaleDateString("vi-VN"),
      "Hạn trả": new Date(item.due_date).toLocaleDateString("vi-VN"),
      "Ngày trả thực tế": item.return_date ? new Date(item.return_date).toLocaleDateString("vi-VN") : "Chưa trả",
      "Hình thức trả": item.drop_box_status === "missing" ? "Hòm trả 24/7 (Sự cố thiếu sách)" : item.is_drop_box || item.status === "returned_drop_box" ? "Hòm trả sách 24/7" : item.status === "returned" ? "Tại quầy" : "Chưa trả",
      "Trạng thái đối soát hòm": item.drop_box_status === "missing" ? "Sự cố thiếu sách (Đang điều tra)" : item.drop_box_status === "pending_audit" ? "Chờ kiểm kê" : item.drop_box_status === "verified_intact" ? "Đã kiểm nhận nguyên vẹn" : item.drop_box_status === "damaged" ? "Hư hại" : "—",
      "Thời điểm thả hòm": item.drop_box_at ? new Date(item.drop_box_at).toLocaleString("vi-VN") : "—",
      "Ghi chú đối soát": item.drop_box_audit_note || "—",
      "Trạng thái": item.drop_box_status === "missing" ? "Sự cố thiếu sách" : item.status === "borrowing" ? "Đang mượn" : item.status === "returned_drop_box" ? "Thả hòm (Chờ kiểm kê)" : "Đã trả",
      "Số lần gia hạn": item.renewal_count || 0
    }));

    const ws = XLSX.utils.json_to_sheet(exportData);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "SoLuuThong");
    XLSX.writeFile(wb, `So_Luu_Thong_Muon_Tra_${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast.success("Đã xuất sổ lưu thông ra file Excel!");
  };

  const pendingDropBoxCount = history.filter(h => h.status === "returned_drop_box" || (h.is_drop_box && h.drop_box_status === "pending_audit")).length;
  const missingDropBoxCount = history.filter(h => h.drop_box_status === "missing").length;

  return (
    <div className="space-y-4 max-w-[1600px] mx-auto">
      <Card className="border-border shadow-xs">
        <CardHeader className="py-4 px-5 border-b border-border/60">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div>
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-primary" />
                <span>Sổ Lưu Thông & Đối Soát Mượn Trả</span>
              </CardTitle>
              <CardDescription className="text-xs">
                Toàn bộ nhật ký các giao dịch lưu thông tài liệu trong thư viện với phân loại kênh trả Tại Quầy hoặc Hòm 24/7.
              </CardDescription>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setBookDropInitialTab("pending");
                  setBookDropModalOpen(true);
                }}
                className={`h-8 text-xs font-semibold gap-1.5 border-sky-400 text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/40 cursor-pointer shadow-2xs ${pendingDropBoxCount > 0 ? "bg-sky-50/80 animate-pulse" : ""}`}
                title="Mở giao diện kiểm kê đối soát sách trả ngoài giờ"
              >
                <Inbox className="h-3.5 w-3.5 text-sky-600" />
                <span>Kiểm Kê Hòm 24/7 {pendingDropBoxCount > 0 ? `(${pendingDropBoxCount})` : ""}</span>
              </Button>

              <Button
                variant="outline"
                size="sm"
                onClick={handleExportExcel}
                className="h-8 text-xs font-semibold gap-1.5 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5 text-emerald-600" />
                <span>Xuất Excel</span>
              </Button>

              <Button
                variant="ghost"
                size="sm"
                onClick={fetchRecords}
                disabled={loading}
                className="h-8 w-8 p-0"
              >
                <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-4 space-y-3.5">
          {/* Hàng 1: 5 thẻ KPI nhỏ gọn bấm lọc nhanh (Phương án 2) */}
          {(() => {
            const borrowingCount = history.filter(isItemBorrowingNormal).length;
            const overdueCount = history.filter(isItemOverdue).length;
            const counterCount = history.filter(isItemReturnedCounter).length;
            const dropBoxCount = history.filter(isItemDropBox).length;

            const kpiItems = [
              {
                key: "borrowing",
                label: "Đang mượn",
                value: borrowingCount,
                icon: BookOpen,
                activeCls: "border-primary bg-primary/10 ring-1 ring-primary/30",
                idleCls: "border-border bg-card hover:border-primary/40 hover:bg-muted/30",
                iconCls: "text-primary bg-primary/10",
                valueCls: "text-foreground",
              },
              {
                key: "overdue",
                label: "Quá hạn",
                value: overdueCount,
                icon: Clock,
                activeCls: "border-destructive bg-destructive/10 ring-1 ring-destructive/30",
                idleCls: "border-border bg-card hover:border-destructive/40 hover:bg-destructive/5",
                iconCls: overdueCount > 0 ? "text-destructive bg-destructive/15" : "text-muted-foreground bg-muted",
                valueCls: overdueCount > 0 ? "text-destructive" : "text-foreground",
              },
              {
                key: "returned",
                label: "Tại quầy",
                value: counterCount,
                icon: CheckCircle2,
                activeCls: "border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-500/30",
                idleCls: "border-border bg-card hover:border-emerald-500/40 hover:bg-emerald-500/5",
                iconCls: "text-emerald-600 bg-emerald-500/10",
                valueCls: "text-emerald-700 dark:text-emerald-400",
              },
              {
                key: "drop_box",
                label: "Hòm 24/7",
                value: dropBoxCount,
                icon: Inbox,
                activeCls: "border-sky-500 bg-sky-500/10 ring-1 ring-sky-500/30",
                idleCls: "border-border bg-card hover:border-sky-500/40 hover:bg-sky-500/5",
                iconCls: "text-sky-600 bg-sky-500/10",
                valueCls: "text-sky-700 dark:text-sky-400",
              },
              {
                key: "missing_drop_box",
                label: "Sự cố thiếu sách",
                value: missingDropBoxCount,
                icon: AlertTriangle,
                activeCls: "border-rose-500 bg-rose-500/10 ring-1 ring-rose-500/30",
                idleCls: missingDropBoxCount > 0
                  ? "border-rose-300 bg-rose-50/50 dark:bg-rose-950/20 hover:border-rose-500"
                  : "border-border bg-card hover:border-rose-400/50 hover:bg-rose-500/5",
                iconCls: missingDropBoxCount > 0 ? "text-rose-600 bg-rose-500/15 animate-pulse" : "text-rose-500/80 bg-rose-500/10",
                valueCls: missingDropBoxCount > 0 ? "text-rose-600" : "text-foreground",
              },
            ];

            const viewModeValue =
              statusFilter === "slips" || statusFilter === "return_slips" ? statusFilter : "all";
            const statusDropdownValue =
              statusFilter === "slips" || statusFilter === "return_slips" ? "all" : statusFilter;

            return (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
                  {kpiItems.map((k) => {
                    const Icon = k.icon;
                    const isActive = statusFilter === k.key;
                    return (
                      <button
                        key={k.key}
                        type="button"
                        onClick={() => setStatusFilter(isActive ? "all" : (k.key as StatusFilterType))}
                        className={`flex items-center justify-between px-3 py-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                          isActive ? k.activeCls : k.idleCls
                        }`}
                        title={isActive ? "Bấm lại để xem tất cả" : `Lọc nhanh: ${k.label}`}
                      >
                        <div className="min-w-0">
                          <p className="text-[11px] font-medium text-muted-foreground truncate">
                            {k.label}
                          </p>
                          <p className={`text-lg font-bold leading-tight mt-0.5 ${k.valueCls}`}>
                            {k.value}
                          </p>
                        </div>
                        <div className={`h-8 w-8 rounded-lg flex items-center justify-center shrink-0 ${k.iconCls}`}>
                          <Icon className="h-4 w-4" />
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Hàng 2: Thanh công cụ 1 dòng gọn gàng (Tìm kiếm + Chế độ xem + Bộ lọc trạng thái — Phương án 3) */}
                <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2.5">
                  <div className="relative flex-1 min-w-0">
                    <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      placeholder="Tìm mã Phiếu mượn (PM-BRW-...), Phiếu trả (RT-...), tên sách, độc giả, mã QR..."
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      className="pl-9 h-9 text-xs"
                    />
                  </div>

                  <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
                    <Select
                      value={viewModeValue}
                      onValueChange={(val) => setStatusFilter(val as StatusFilterType)}
                    >
                      <SelectTrigger className="h-9 w-full sm:w-[210px] text-xs font-semibold">
                        <div className="flex items-center gap-1.5 truncate">
                          <QrCode className="h-3.5 w-3.5 text-primary shrink-0" />
                          <SelectValue placeholder="Chế độ xem" />
                        </div>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">Sổ giao dịch ({history.length})</SelectItem>
                        <SelectItem value="slips">Phiếu mượn đối soát ({borrowSlips.length})</SelectItem>
                        <SelectItem value="return_slips">Phiếu trả điện tử ({groupedReturnSlips.length})</SelectItem>
                      </SelectContent>
                    </Select>

                    <Select
                      value={statusDropdownValue}
                      onValueChange={(val) => setStatusFilter(val as StatusFilterType)}
                    >
                      <SelectTrigger className="h-9 w-full sm:w-[195px] text-xs font-medium">
                        <div className="flex items-center gap-1.5 truncate">
                          <Filter className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <SelectValue placeholder="Bộ lọc trạng thái" />
                        </div>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">Tất cả trạng thái ({history.length})</SelectItem>
                        <SelectItem value="borrowing">Đang mượn ({borrowingCount})</SelectItem>
                        <SelectItem value="overdue">Quá hạn ({overdueCount})</SelectItem>
                        <SelectItem value="returned">Trả tại quầy ({counterCount})</SelectItem>
                        <SelectItem value="drop_box">Trả Hòm 24/7 ({dropBoxCount})</SelectItem>
                        <SelectItem value="missing_drop_box">Sự cố thiếu sách ({missingDropBoxCount})</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </>
            );
          })()}

          {/* Table */}
          {statusFilter === "slips" ? (
            <div className="rounded-lg border border-border overflow-hidden">
              <Table key="table-slips">
                <TableHeader>
                  <TableRow className="bg-muted/30">
                    <TableHead className="text-xs">Mã Phiếu Mượn Chính Thức</TableHead>
                    <TableHead className="text-xs">Độc giả</TableHead>
                    <TableHead className="text-xs">Danh sách ấn phẩm & Bản sao</TableHead>
                    <TableHead className="text-xs">Ngày mượn & Hạn trả (14 ngày)</TableHead>
                    <TableHead className="text-xs">Thủ thư xác nhận</TableHead>
                    <TableHead className="text-xs text-right">Thao tác đối soát</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredSlips.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center py-10 text-xs text-muted-foreground">
                        Không tìm thấy Phiếu mượn chính thức nào phù hợp.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredSlips.map((slip: any, sIdx: number) => (
                      <TableRow key={`${slip.pass_code}-${sIdx}`} className="hover:bg-muted/10 transition-colors">
                        <TableCell className="py-2.5">
                          <code className="px-2 py-1 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 font-mono font-bold text-xs">
                            {slip.pass_code}
                          </code>
                          {slip.pass_code?.startsWith("PM-BRW-") && (
                            <p className="text-[10px] text-muted-foreground font-mono mt-1">
                              Từ nháp: {slip.pass_code.replace(/^PM-BRW-/, "DRAFT-BRW-")}
                            </p>
                          )}
                        </TableCell>
                        <TableCell className="py-2.5">
                          <p className="font-medium text-xs text-foreground">{slip.reader_name}</p>
                          <p className="text-[11px] font-mono text-primary">{slip.card_number}</p>
                        </TableCell>
                        <TableCell className="py-2.5">
                          <div className="space-y-1">
                            {(slip.items || []).map((it: any, idx: number) => (
                              <div key={idx} className="text-xs flex items-center gap-1.5">
                                <span className="font-semibold text-foreground truncate max-w-[220px]">
                                  {it.title || it.book_title}
                                </span>
                                <Badge variant="outline" className="font-mono text-[10px] py-0 px-1.5">
                                  {it.qr_code || it.copy_qr_code || it.copyQr}
                                </Badge>
                              </div>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell className="py-2.5 text-xs">
                          <p className="text-muted-foreground">
                            Mượn: <strong className="text-foreground">{formatViDate(slip.borrowDate || slip.created_at)}</strong>
                          </p>
                          <p className="text-emerald-700 dark:text-emerald-400">
                            Hạn trả: <strong>{formatViDate(slip.dueDate)}</strong>
                          </p>
                        </TableCell>
                        <TableCell className="py-2.5 text-xs">
                          <span className="font-medium text-foreground">{slip.librarianName || "Trần Thủ Thư"}</span>
                        </TableCell>
                        <TableCell className="py-2.5 text-right">
                          <Button
                            size="sm"
                            className="h-7 text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                            onClick={() => {
                              setSelectedSlip(slip);
                              setSlipModalOpen(true);
                            }}
                          >
                            <QrCode className="h-3.5 w-3.5" />
                            Xem Phiếu & Đối Soát
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          ) : statusFilter === "return_slips" ? (
            <div className="rounded-lg border border-border overflow-hidden">
              <Table key="table-return-slips">
                <TableHeader>
                  <TableRow className="bg-muted/30">
                    <TableHead className="text-xs">Mã Phiếu Trả Điện Tử</TableHead>
                    <TableHead className="text-xs">Độc giả</TableHead>
                    <TableHead className="text-xs">Danh sách ấn phẩm &amp; Bản sao đã trả</TableHead>
                    <TableHead className="text-xs">Thời điểm &amp; Kênh trả</TableHead>
                    <TableHead className="text-xs">Thủ thư xác nhận</TableHead>
                    <TableHead className="text-xs text-right">Thao tác đối soát</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredReturnSlips.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center py-10 text-xs text-muted-foreground">
                        Không tìm thấy Phiếu trả điện tử nào phù hợp.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredReturnSlips.map((rSlip: any, rIdx: number) => (
                      <TableRow key={`${rSlip.return_slip_code}-${rIdx}`} className="hover:bg-muted/10 transition-colors">
                        <TableCell className="py-2.5">
                          <code className="px-2 py-1 rounded-md bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-500/30 font-mono font-bold text-xs">
                            {rSlip.return_slip_code}
                          </code>
                        </TableCell>
                        <TableCell className="py-2.5">
                          <p className="font-medium text-xs text-foreground">{rSlip.reader_name}</p>
                          <p className="text-[11px] font-mono text-primary">{rSlip.card_number}</p>
                        </TableCell>
                        <TableCell className="py-2.5">
                          <div className="space-y-1">
                            {(rSlip.items || []).map((it: any, idx: number) => (
                              <div key={idx} className="text-xs flex items-center gap-1.5 flex-wrap">
                                <span className="font-semibold text-foreground truncate max-w-[220px]">
                                  {it.book_title}
                                </span>
                                <Badge variant="outline" className="font-mono text-[10px] py-0 px-1.5">
                                  {it.qr_code}
                                </Badge>
                              </div>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell className="py-2.5 text-xs">
                          <p className="font-medium text-foreground">
                            {formatViDate(rSlip.return_date)}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            {rSlip.return_channel === "drop_box_247" ? "Hòm trả 24/7" : "Tại quầy"}
                          </p>
                        </TableCell>
                        <TableCell className="py-2.5 text-xs">
                          <span className="font-medium text-foreground">{rSlip.librarian_name}</span>
                        </TableCell>
                        <TableCell className="py-2.5 text-right">
                          <Button
                            size="sm"
                            className="h-7 text-xs gap-1.5 bg-sky-600 hover:bg-sky-700 text-white font-semibold cursor-pointer"
                            onClick={() => handleOpenReturnSlipByCode(rSlip.return_slip_code)}
                          >
                            <QrCode className="h-3.5 w-3.5" />
                            Xem Phiếu Trả
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div className="rounded-lg border border-border overflow-hidden">
              <Table key={`table-${statusFilter}`}>
                <TableHeader>
                  <TableRow className="bg-muted/30">
                    <TableHead className="text-xs">Ấn phẩm &amp; Bản sao</TableHead>
                    <TableHead className="text-xs">Phiếu mượn / Phiếu trả</TableHead>
                    <TableHead className="text-xs">Độc giả</TableHead>
                    <TableHead className="text-xs">Ngày mượn</TableHead>
                    <TableHead className="text-xs">Hạn trả</TableHead>
                    <TableHead className="text-xs">Hình thức & Kênh trả</TableHead>
                    <TableHead className="text-xs text-right">Trạng thái</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody key={`tbody-${statusFilter}`}>
                  {filteredHistory.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="text-center py-10 text-xs text-muted-foreground">
                        Không tìm thấy giao dịch lưu thông nào phù hợp.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredHistory.map((item, idx) => {
                      const dueInfo = getDueStatus(item.due_date, item.status, item.fine_already_paid, item.is_drop_box, item.drop_box_status);
                      const isDropBox = Boolean(item.is_drop_box || item.status === "returned_drop_box");

                      return (
                        <TableRow key={`${statusFilter}-${item.id}-${idx}`} className="hover:bg-muted/10 transition-colors">
                          <TableCell className="py-2.5">
                            <p className="font-semibold text-xs text-foreground max-w-[260px] truncate">{item.book_title}</p>
                            <p className="text-[11px] font-mono text-muted-foreground">{item.qr_code}</p>
                          </TableCell>
                          <TableCell className="py-2.5">
                            <div className="flex flex-col items-start gap-1">
                              {item.pass_code ? (
                                <button
                                  type="button"
                                  onClick={() => handleOpenSlipByCode(item.pass_code!, item)}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 font-mono font-bold text-[10px] cursor-pointer transition-colors"
                                  title="Bấm để mở Phiếu mượn chính thức & đối soát"
                                >
                                  <QrCode className="h-3 w-3" />
                                  PM: {item.pass_code}
                                </button>
                              ) : (
                                <span className="text-xs text-muted-foreground">—</span>
                              )}
                              {item.return_slip_code && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenReturnSlipByCode(item.return_slip_code!)}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-500/10 hover:bg-sky-500/20 text-sky-700 dark:text-sky-300 border border-sky-500/30 font-mono font-bold text-[10px] cursor-pointer transition-colors"
                                  title="Bấm để mở Phiếu trả sách điện tử & đối chiếu"
                                >
                                  <QrCode className="h-3 w-3" />
                                  PT: {item.return_slip_code}
                                </button>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="py-2.5">
                            <p className="font-medium text-xs text-foreground">{item.reader_name}</p>
                            <p className="text-[11px] font-mono text-primary">{item.card_number}</p>
                          </TableCell>
                          <TableCell className="py-2.5 text-xs text-muted-foreground">
                            {new Date(item.borrow_date).toLocaleDateString("vi-VN")}
                          </TableCell>
                          <TableCell className="py-2.5 text-xs">
                            <span className="font-medium text-foreground">{new Date(item.due_date).toLocaleDateString("vi-VN")}</span>
                          </TableCell>
                          <TableCell className="py-2.5 text-xs">
                            {item.drop_box_status === "missing" ? (
                              <div className="space-y-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <Badge className="bg-rose-50 text-rose-700 border-rose-300 dark:bg-rose-950/50 dark:text-rose-300 text-[10px] font-bold gap-1 py-0 px-1.5">
                                    <AlertTriangle className="h-2.5 w-2.5 text-rose-600" /> Hòm 24/7 (Sự cố thiếu sách)
                                  </Badge>
                                  {(() => {
                                    const pList = parseProofImages(item.drop_box_proof_image);
                                    if (pList.length === 0) return null;
                                    return (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setPreviewProofImg({
                                            url: pList[0],
                                            urls: pList,
                                            title: item.book_title,
                                            reader: `${item.reader_name} (${item.card_number})`,
                                            time: item.drop_box_at ? new Date(item.drop_box_at).toLocaleString("vi-VN") : undefined
                                          })
                                        }
                                        className="inline-flex items-center gap-1 text-[10px] font-semibold text-rose-600 hover:text-rose-800 underline cursor-pointer"
                                      >
                                        <Eye className="h-2.5 w-2.5" /> Ảnh minh chứng {pList.length > 1 ? `(${pList.length})` : ""}
                                      </button>
                                    );
                                  })()}
                                </div>
                                {item.drop_box_at && (
                                  <p className="text-[10px] text-muted-foreground font-mono">
                                    Gửi hòm: {new Date(item.drop_box_at).toLocaleString("vi-VN")}
                                  </p>
                                )}
                                {item.drop_box_audited_at && (
                                  <p className="text-[10px] text-rose-700 dark:text-rose-400 font-medium">
                                    Báo thiếu: {new Date(item.drop_box_audited_at).toLocaleString("vi-VN")}
                                    {item.drop_box_audited_by_name ? ` (${item.drop_box_audited_by_name})` : ""}
                                  </p>
                                )}
                                {item.drop_box_audit_note && (
                                  <p className="text-[10px] text-muted-foreground italic truncate max-w-[200px]" title={item.drop_box_audit_note}>
                                    "{item.drop_box_audit_note}"
                                  </p>
                                )}
                                <div className="pt-0.5">
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => {
                                      setSelectedIncident(item);
                                      setIncidentProgressNote("");
                                      setIncidentModalOpen(true);
                                    }}
                                    className="h-6 text-[10px] px-2 py-0 border-rose-400 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 gap-1 font-semibold cursor-pointer shadow-2xs"
                                  >
                                    <Eye className="h-2.5 w-2.5" /> Xem chi tiết sự cố
                                  </Button>
                                </div>
                              </div>
                            ) : isDropBox ? (
                              <div className="space-y-0.5">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <Badge className="bg-sky-50 text-sky-700 border-sky-300 dark:bg-sky-950/40 dark:text-sky-300 text-[10px] font-bold gap-1 py-0 px-1.5">
                                    <Inbox className="h-2.5 w-2.5" /> Hòm trả 24/7
                                  </Badge>
                                  {(() => {
                                    const proofStr = String(item.drop_box_proof_image || "").trim();
                                    let pList: string[] = [];
                                    if (proofStr.startsWith("[") && proofStr.endsWith("]")) {
                                      try {
                                        const parsed = JSON.parse(proofStr);
                                        if (Array.isArray(parsed)) pList = parsed.filter(Boolean);
                                      } catch {}
                                    } else if (proofStr) {
                                      pList = [proofStr];
                                    }
                                    if (pList.length === 0) return null;
                                    return (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setPreviewProofImg({
                                            url: pList[0],
                                            urls: pList,
                                            title: item.book_title,
                                            reader: `${item.reader_name} (${item.card_number})`,
                                            time: item.drop_box_at ? new Date(item.drop_box_at).toLocaleString("vi-VN") : undefined
                                          })
                                        }
                                        className="inline-flex items-center gap-1 text-[10px] font-semibold text-sky-600 hover:text-sky-800 underline cursor-pointer"
                                      >
                                        <Eye className="h-2.5 w-2.5" /> Ảnh minh chứng {pList.length > 1 ? `(${pList.length})` : ""}
                                      </button>
                                    );
                                  })()}
                                </div>
                                {item.drop_box_at && (
                                  <p className="text-[10px] text-muted-foreground font-mono">
                                    Tiếp nhận: {new Date(item.drop_box_at).toLocaleString("vi-VN")}
                                  </p>
                                )}
                                {item.drop_box_audited_by_name && (
                                  <p className="text-[10px] text-emerald-700 dark:text-emerald-400 font-medium">
                                    Xác nhận: {item.drop_box_audited_by_name}
                                    {item.drop_box_audited_at ? ` (${new Date(item.drop_box_audited_at).toLocaleString("vi-VN")})` : ""}
                                  </p>
                                )}
                                {item.drop_box_audit_note && (
                                  <p className="text-[10px] text-muted-foreground italic truncate max-w-[180px]" title={item.drop_box_audit_note}>
                                    "{item.drop_box_audit_note}"
                                  </p>
                                )}
                              </div>
                            ) : item.status === "returned" ? (
                              <div className="space-y-0.5">
                                <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300 text-[10px] font-semibold py-0 px-1.5">
                                  🏢 Tại quầy
                                </Badge>
                                <p className="text-[10px] text-muted-foreground">
                                  {item.return_date ? new Date(item.return_date).toLocaleDateString("vi-VN") : "—"}
                                </p>
                                {item.processed_by_name && (
                                  <p className="text-[10px] text-muted-foreground truncate max-w-[120px]">
                                    Thủ thư: {item.processed_by_name}
                                  </p>
                                )}
                              </div>
                            ) : (
                              <span className="text-muted-foreground text-xs">—</span>
                            )}
                          </TableCell>
                          <TableCell className="py-2.5 text-right">
                            <div className="flex flex-col items-end gap-1">
                              <Badge variant="outline" className={`text-[10px] font-semibold py-0.5 px-2 ${dueInfo.color}`}>
                                {dueInfo.label}
                              </Badge>
                              {item.drop_box_status === "missing" && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => {
                                    setSelectedIncident(item);
                                    setIncidentProgressNote("");
                                    setIncidentModalOpen(true);
                                  }}
                                  className="h-6 text-[10px] px-2 text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer gap-1"
                                >
                                  <AlertTriangle className="h-2.5 w-2.5" /> Xử lý sự cố
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Confirmation Dialog Component */}
      {ConfirmDialogComponent}

      {/* Official Borrow Slip (Phiếu Mượn & Chứng Từ Đối Soát) Modal */}
      <ExitPassModal
        open={slipModalOpen}
        onOpenChange={setSlipModalOpen}
        passData={selectedSlip}
      />

      {/* Electronic Return Slip (Phiếu Trả Sách Điện Tử) Modal */}
      <ReturnSlipModal
        open={returnSlipModalOpen}
        onOpenChange={setReturnSlipModalOpen}
        slipData={selectedReturnSlip}
        onOpenBorrowSlip={(slipCode) => {
          setReturnSlipModalOpen(false);
          handleOpenSlipByCode(slipCode);
        }}
      />

      {/* Book Drop Audit Modal for Librarians */}
      <BookDropAuditModal
        open={bookDropModalOpen}
        onOpenChange={setBookDropModalOpen}
        onSuccess={fetchRecords}
        initialTab={bookDropInitialTab}
      />

      {/* Proof Image Preview Modal */}
      <Dialog open={Boolean(previewProofImg)} onOpenChange={(v) => !v && setPreviewProofImg(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold flex items-center gap-2">
              <ImageIcon className="w-5 h-5 text-sky-600" />
              Ảnh Minh Chứng Độc Giả Thả Hòm 24/7
            </DialogTitle>
            <DialogDescription className="text-xs">
              Ấn phẩm: <strong>{previewProofImg?.title}</strong> • Độc giả: <strong>{previewProofImg?.reader}</strong>
              {previewProofImg?.time ? ` • Lúc: ${previewProofImg.time}` : ""}
            </DialogDescription>
          </DialogHeader>
          {previewProofImg && (
            <div className="space-y-3">
              <div className="rounded-xl overflow-hidden border bg-slate-950 flex items-center justify-center max-h-[55vh]">
                <img
                  src={previewProofImg.url}
                  alt="Ảnh minh chứng thả sách"
                  className="max-h-[55vh] w-auto object-contain"
                />
              </div>
              {previewProofImg.urls && previewProofImg.urls.length > 1 && (
                <div className="flex items-center gap-2 overflow-x-auto py-1">
                  {previewProofImg.urls.map((u, i) => (
                    <img
                      key={i}
                      src={u}
                      alt={`Ảnh #${i + 1}`}
                      onClick={() => setPreviewProofImg((prev) => prev ? { ...prev, url: u } : null)}
                      className={`h-12 w-16 object-cover rounded-md border-2 cursor-pointer transition-all ${
                        previewProofImg.url === u ? "border-sky-500 scale-105 shadow-sm" : "border-slate-300 opacity-70 hover:opacity-100"
                      }`}
                      title={`Ảnh #${i + 1}/${previewProofImg.urls?.length} - Bấm để xem`}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setPreviewProofImg(null)}>
              Đóng ảnh
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Incident Detail & Resolution Dialog */}
      <Dialog open={incidentModalOpen} onOpenChange={setIncidentModalOpen}>
        <DialogContent className="max-w-4xl w-[95vw] sm:w-full p-0 overflow-hidden rounded-2xl shadow-2xl border border-rose-500/30 max-h-[90vh] flex flex-col bg-background">
          {/* Header */}
          <div className="bg-gradient-to-r from-rose-700 via-rose-800 to-red-900 px-5 py-3.5 text-white flex items-center justify-between border-b border-white/10 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <div className="h-9 w-9 rounded-xl bg-white/15 backdrop-blur-md flex items-center justify-center shrink-0 border border-white/20 shadow-xs">
                <AlertOctagon className="w-5 h-5 text-rose-200" />
              </div>
              <div className="min-w-0">
                <DialogTitle className="text-base sm:text-lg font-bold text-white tracking-tight truncate">
                  Chi Tiết Sự Cố Thiếu Sách – Hòm Trả 24/7
                </DialogTitle>
                <DialogDescription className="text-rose-100/90 text-xs truncate mt-0.5">
                  Hồ sơ xác minh và giải quyết trường hợp độc giả khai báo trả nhưng không tìm thấy sách trong hòm
                </DialogDescription>
              </div>
            </div>
            <Badge className="bg-rose-950/80 text-rose-200 border-rose-400/40 text-[11px] font-bold py-1 px-2.5 shrink-0">
              🚨 Đang thụ lý điều tra
            </Badge>
          </div>

          {selectedIncident && (
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Column 1: Sách & Độc giả + Dòng thời gian */}
                <div className="space-y-4">
                  {/* Card Sách & Độc Giả */}
                  <div className="rounded-xl border border-border/80 bg-muted/20 p-4 space-y-3">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                      <BookOpen className="w-3.5 h-3.5 text-primary" /> Thông tin ấn phẩm & Bạn đọc
                    </h4>

                    <div className="flex items-start gap-3">
                      {selectedIncident.cover_image ? (
                        <img
                          src={selectedIncident.cover_image}
                          alt={selectedIncident.book_title}
                          className="w-14 h-20 object-cover rounded-md border shadow-2xs shrink-0"
                        />
                      ) : (
                        <div className="w-14 h-20 bg-muted rounded-md border flex items-center justify-center shrink-0">
                          <BookOpen className="w-6 h-6 text-muted-foreground" />
                        </div>
                      )}
                      <div className="space-y-1 min-w-0">
                        <p className="font-bold text-sm text-foreground leading-tight line-clamp-2">
                          {selectedIncident.book_title}
                        </p>
                        <div className="flex items-center gap-2 flex-wrap">
                          <Badge variant="outline" className="font-mono text-[11px] py-0 px-2 bg-background">
                            {selectedIncident.qr_code}
                          </Badge>
                          {selectedIncident.pass_code && (
                            <Badge variant="outline" className="font-mono text-[10px] py-0 px-1.5 bg-emerald-50 text-emerald-700 border-emerald-300">
                              PM: {selectedIncident.pass_code}
                            </Badge>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-border/60 grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <span className="text-muted-foreground block text-[10px]">Độc giả khai báo:</span>
                        <strong className="text-foreground">{selectedIncident.reader_name}</strong>
                      </div>
                      <div>
                        <span className="text-muted-foreground block text-[10px]">Mã thẻ độc giả:</span>
                        <strong className="font-mono text-primary">{selectedIncident.card_number}</strong>
                      </div>
                      {selectedIncident.reader_phone && (
                        <div className="col-span-2">
                          <span className="text-muted-foreground inline text-[10px]">SĐT liên hệ: </span>
                          <strong className="text-foreground">{selectedIncident.reader_phone}</strong>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Card Dòng Thời Gian */}
                  <div className="rounded-xl border border-border/80 bg-muted/20 p-4 space-y-3">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-amber-600" /> Dòng thời gian sự cố
                    </h4>

                    <div className="space-y-2 text-xs">
                      <div className="flex items-start gap-2.5">
                        <div className="w-2 h-2 rounded-full bg-slate-400 mt-1 shrink-0" />
                        <div>
                          <p className="text-muted-foreground text-[11px]">Ngày mượn & Hạn trả</p>
                          <p className="font-medium text-foreground">
                            {formatViDate(selectedIncident.borrow_date)} → {formatViDate(selectedIncident.due_date)}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-start gap-2.5">
                        <div className="w-2 h-2 rounded-full bg-sky-500 mt-1 shrink-0" />
                        <div>
                          <p className="text-muted-foreground text-[11px]">Độc giả xác nhận gửi vào Hòm 24/7</p>
                          <p className="font-medium text-sky-700 dark:text-sky-300 font-mono">
                            {selectedIncident.drop_box_at ? new Date(selectedIncident.drop_box_at).toLocaleString("vi-VN") : "—"}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-start gap-2.5">
                        <div className="w-2 h-2 rounded-full bg-rose-500 mt-1 shrink-0" />
                        <div>
                          <p className="text-muted-foreground text-[11px]">Thủ thư kiểm kê phát hiện thiếu sách</p>
                          <p className="font-medium text-rose-700 dark:text-rose-400 font-mono">
                            {selectedIncident.drop_box_audited_at ? new Date(selectedIncident.drop_box_audited_at).toLocaleString("vi-VN") : "—"}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            Người ghi nhận: <strong>{selectedIncident.drop_box_audited_by_name || "Thủ thư đối soát"}</strong>
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Card Ảnh Minh Chứng */}
                  <div className="rounded-xl border border-border/80 bg-muted/20 p-4 space-y-2.5">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                      <ImageIcon className="w-3.5 h-3.5 text-sky-600" /> Ảnh minh chứng độc giả đã tải lên
                    </h4>

                    {(() => {
                      const proofList = parseProofImages(selectedIncident.drop_box_proof_image);
                      if (proofList.length === 0) {
                        return (
                          <p className="text-xs text-muted-foreground italic py-1">
                            Độc giả không tải lên ảnh chụp minh chứng lúc gửi vào hòm.
                          </p>
                        );
                      }
                      return (
                        <div className="space-y-2">
                          <div className="flex items-center gap-2 overflow-x-auto py-1">
                            {proofList.map((url, i) => (
                              <div
                                key={i}
                                onClick={() =>
                                  setPreviewProofImg({
                                    url,
                                    urls: proofList,
                                    title: selectedIncident.book_title,
                                    reader: `${selectedIncident.reader_name} (${selectedIncident.card_number})`,
                                    time: selectedIncident.drop_box_at ? new Date(selectedIncident.drop_box_at).toLocaleString("vi-VN") : undefined
                                  })
                                }
                                className="group relative w-20 h-16 rounded-lg overflow-hidden border border-border bg-slate-950 shrink-0 cursor-pointer hover:border-rose-500 transition-all shadow-xs"
                              >
                                <img src={url} alt={`Minh chứng #${i + 1}`} className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                                <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                                  <Eye className="w-4 h-4 text-white" />
                                </div>
                              </div>
                            ))}
                          </div>
                          <p className="text-[10px] text-muted-foreground">
                            Nhấp vào ảnh để phóng to và đối chiếu góc máy/hòm trả sách.
                          </p>
                        </div>
                      );
                    })()}
                  </div>
                </div>

                {/* Column 2: Nhật ký xác minh & Quyết định giải quyết */}
                <div className="space-y-4">
                  {/* Card Lịch Sử & Ghi Chú Tiến Trình */}
                  <div className="rounded-xl border border-rose-500/20 bg-rose-50/20 dark:bg-rose-950/10 p-4 space-y-3">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-rose-800 dark:text-rose-300 flex items-center gap-1.5">
                      <History className="w-3.5 h-3.5 text-rose-600" /> Nhật ký điều tra & Ghi chú sự cố
                    </h4>

                    <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                      {selectedIncident.drop_box_audit_note ? (
                        selectedIncident.drop_box_audit_note.split("\n").filter(Boolean).map((line, idx) => (
                          <div key={idx} className="p-2 rounded-lg bg-background/80 border border-border/60 text-xs space-y-0.5 shadow-2xs">
                            <p className="text-foreground leading-relaxed font-sans">{line}</p>
                          </div>
                        ))
                      ) : (
                        <p className="text-xs text-muted-foreground italic py-2">
                          Chưa có ghi chú xác minh bổ sung nào.
                        </p>
                      )}
                    </div>

                    {/* Thêm ghi chú mới */}
                    <div className="pt-2 border-t border-rose-200 dark:border-rose-900/40 space-y-2">
                      <label className="text-[11px] font-semibold text-foreground flex items-center gap-1">
                        <MessageSquare className="w-3 h-3 text-rose-600" /> Thêm ghi chú tiến độ xác minh:
                      </label>
                      <Textarea
                        placeholder="VD: Đã trích xuất camera hòm trả 21h15, đang gọi điện liên hệ độc giả xác nhận..."
                        value={incidentProgressNote}
                        onChange={(e) => setIncidentProgressNote(e.target.value)}
                        className="text-xs min-h-[60px] bg-background resize-none"
                      />
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={handleSaveIncidentNote}
                        disabled={savingIncidentNote || !incidentProgressNote.trim()}
                        className="h-7 text-xs font-semibold gap-1 border-rose-300 text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                      >
                        <Check className="w-3 h-3" />
                        {savingIncidentNote ? "Đang lưu..." : "Lưu ghi chú tiến trình"}
                      </Button>
                    </div>
                  </div>

                  {/* Card Các Quyết Định Giải Quyết */}
                  <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-primary" /> Quyết định giải quyết sự cố
                    </h4>

                    <div className="space-y-2.5">
                      {/* Quyết định 1: Tìm thấy sách & Nhập kho */}
                      <div className="p-3 rounded-xl border border-emerald-500/30 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-2">
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                            Phương án 1: Tìm thấy sách & Nhập kho
                          </p>
                          <Badge className="bg-emerald-600 text-white text-[10px] py-0 px-1.5">Nguyên vẹn</Badge>
                        </div>
                        <p className="text-[11px] text-muted-foreground leading-normal">
                          Sau khi đối soát camera hoặc kiểm tra lại hòm sách, xác nhận sách đã có mặt và nguyên vẹn. Hệ thống sẽ hoàn tất trả sách và cấp Phiếu Trả Điện Tử.
                        </p>
                        <Button
                          size="sm"
                          onClick={() => handleResolveFoundIntact(selectedIncident)}
                          disabled={submittingResolution}
                          className="w-full h-8 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5 cursor-pointer shadow-xs"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Xác nhận tìm thấy & Hoàn tất trả sách
                        </Button>
                      </div>

                      {/* Quyết định 2: Lập biên bản mất sách */}
                      <div className="p-3 rounded-xl border border-rose-500/30 bg-rose-50/40 dark:bg-rose-950/20 space-y-2">
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-bold text-rose-800 dark:text-rose-300 flex items-center gap-1.5">
                            <XCircle className="w-4 h-4 text-rose-600" />
                            Phương án 2: Lập biên bản mất sách
                          </p>
                          <Badge className="bg-rose-600 text-white text-[10px] py-0 px-1.5">Bồi hoàn hiện vật</Badge>
                        </div>
                        <p className="text-[11px] text-muted-foreground leading-normal">
                          Xác nhận độc giả không bỏ sách vào hòm hoặc sách bị mất mát. Chuyển sang biên bản xử lý bồi hoàn hiện vật phi tiền tệ Athenaeum.
                        </p>
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => setConfirmLostDialogOpen(true)}
                          disabled={submittingResolution}
                          className="w-full h-8 text-xs font-bold gap-1.5 cursor-pointer shadow-xs"
                        >
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Lập biên bản mất sách (Hiện vật)
                        </Button>
                      </div>

                      {/* Nút mở nhanh trong Modal đối soát */}
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setIncidentModalOpen(false);
                          setBookDropInitialTab("missing");
                          setBookDropModalOpen(true);
                        }}
                        className="w-full h-7 text-[11px] text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/40 gap-1 cursor-pointer"
                      >
                        <ArrowRight className="w-3 h-3" /> Mở trong Modal Đối Soát Hòm 24/7 chuyên dụng
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Footer */}
          <div className="px-5 py-3 bg-muted/40 border-t border-border flex items-center justify-between shrink-0">
            <span className="text-[11px] text-muted-foreground">
              Mã giao dịch mượn trả: <strong>#{selectedIncident?.id}</strong>
            </span>
            <Button variant="outline" size="sm" onClick={() => setIncidentModalOpen(false)} className="h-8 text-xs">
              Đóng chi tiết
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Sub-Dialog: Confirm Lost Book (Lập biên bản mất sách phi tiền tệ) */}
      <Dialog open={confirmLostDialogOpen} onOpenChange={setConfirmLostDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-base font-bold flex items-center gap-2 text-rose-700 dark:text-rose-400">
              <AlertTriangle className="w-5 h-5 text-rose-600" />
              Lập Biên Bản Mất Sách (Sự Cố Hòm 24/7)
            </DialogTitle>
            <DialogDescription className="text-xs">
              Chuyển hồ sơ sự cố thiếu sách sang biên bản bồi hoàn hiện vật phi tiền tệ Athenaeum.
            </DialogDescription>
          </DialogHeader>

          {selectedIncident && (
            <div className="space-y-3 py-2 text-xs">
              <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 text-rose-900 dark:text-rose-200 space-y-1">
                <p>
                  Ấn phẩm: <strong>{selectedIncident.book_title}</strong> ({selectedIncident.qr_code})
                </p>
                <p>
                  Độc giả: <strong>{selectedIncident.reader_name}</strong> • Mã thẻ: <strong>{selectedIncident.card_number}</strong>
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-foreground">Hình thức bồi hoàn hiện vật (Phi tiền tệ):</label>
                <Input
                  value={lostRemediationAction}
                  onChange={(e) => setLostRemediationAction(e.target.value)}
                  className="text-xs h-8"
                  placeholder="Nhập hình thức bồi hoàn..."
                />
                <p className="text-[10px] text-muted-foreground">
                  Chính sách Athenaeum áp dụng phương án bồi hoàn hiện vật (sách thay thế/phục hồi) nhằm giữ gìn kho tư liệu.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-foreground">Ghi chú xác minh lập biên bản:</label>
                <Textarea
                  value={incidentProgressNote}
                  onChange={(e) => setIncidentProgressNote(e.target.value)}
                  placeholder="Ghi nhận kết quả kiểm tra camera và xác nhận mất sách..."
                  className="text-xs min-h-[60px]"
                />
              </div>
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setConfirmLostDialogOpen(false)}
              disabled={submittingResolution}
            >
              Hủy
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => selectedIncident && handleResolveConfirmLost(selectedIncident)}
              disabled={submittingResolution}
              className="gap-1.5"
            >
              <AlertOctagon className="w-4 h-4" />
              {submittingResolution ? "Đang lập biên bản..." : "Xác nhận & Lập biên bản"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
export default CirculationHistoryView;

