import { useState, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Activity, User, Clock, Eye, Download, Printer } from "lucide-react";
import * as XLSX from "xlsx";
import api from "@/services/api";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";

interface ActivityLog {
  id: number;
  user_id: number;
  user_name: string;
  user_email: string;
  user_role: string;
  action: string;
  target_type: string;
  target_id: number;
  details: string;
  before_data?: string | null;
  after_data?: string | null;
  outcome?: string | null;
  created_at: string;
}

export default function ActivityLogsPage() {
  const { user } = useAuth();
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedDiffLog, setSelectedDiffLog] = useState<ActivityLog | null>(null);

  const fetchLogs = async () => {
    setLoading(true);
    try {
      const response = await api.get("/activity-logs");
      setLogs(response.data);
    } catch (error) {
      console.error("Lỗi khi tải nhật ký hoạt động:", error);
      toast.error("Không thể tải danh sách nhật ký hoạt động");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchLogs();
  }, []);

  const getActionBadge = (action: string) => {
    switch (action?.toUpperCase()) {
      case "BORROW":
      case "BORROW_BOOK":
      case "APPROVE_DRAFT_BORROW":
        return <Badge className="bg-primary hover:bg-primary/90">Mượn sách</Badge>;
      case "RETURN":
      case "RETURN_BOOK":
      case "DROP_BOX_RETURN":
        return <Badge className="bg-success hover:bg-success/90">Trả sách</Badge>;
      case "RENEW":
        return <Badge variant="outline" className="border-sky-500 text-sky-600">Gia hạn</Badge>;
      case "HANDOVER_RESERVATION":
        return <Badge variant="outline" className="border-emerald-500 text-emerald-600">Giao đặt trước</Badge>;
      case "DROP_BOX_AUDIT":
        return <Badge variant="outline" className="border-indigo-500 text-indigo-600">Đối soát hòm 24/7</Badge>;
      case "RECEIPT_VERIFIED":
        return <Badge variant="outline" className="border-teal-500 text-teal-600">Đối soát phiếu mượn</Badge>;
      case "REPORT_BOOK_INCIDENT":
        return <Badge variant="outline" className="border-orange-500 text-orange-600">Biên bản sự cố</Badge>;
      case "RESOLVE_VIOLATION":
        return <Badge variant="outline" className="border-emerald-500 text-emerald-700">Xác nhận khắc phục</Badge>;
      case "PROPOSE_CONFIG":
        return <Badge variant="outline" className="border-amber-500 text-amber-600">Đề xuất quy chế</Badge>;
      case "APPROVE_CONFIG":
        return <Badge variant="outline" className="border-emerald-600 text-emerald-700">Duyệt quy chế</Badge>;
      case "REJECT_CONFIG":
        return <Badge variant="destructive">Từ chối quy chế</Badge>;
      case "CREATE_BOOK":
        return <Badge variant="outline" className="border-blue-500 text-blue-600">Biên mục đầu sách</Badge>;
      case "UPDATE_BOOK_METADATA":
        return <Badge variant="outline" className="border-amber-500 text-amber-600">Sửa thông tin sách</Badge>;
      case "MOVE_LOCATION":
        return <Badge variant="outline" className="border-cyan-500 text-cyan-600">Đổi vị trí kệ</Badge>;
      case "PROPOSE_BOOK_CREATE":
      case "PROPOSE_BOOK_RESTOCK":
      case "PROPOSE_BOOK_IMPORT":
      case "PROPOSE_BOOK_DELETE":
      case "PROPOSE_BOOK_UPDATE_SENSITIVE":
        return <Badge variant="outline" className="border-amber-500 text-amber-700 bg-amber-500/10">Lập phiếu kho</Badge>;
      case "APPROVE_BOOK_REQUEST":
        return <Badge className="bg-emerald-600 hover:bg-emerald-700 text-white">Duyệt phiếu kho</Badge>;
      case "REJECT_BOOK_REQUEST":
        return <Badge variant="destructive">Từ chối phiếu kho</Badge>;
      case "CANCEL_BOOK_REQUEST":
        return <Badge variant="secondary">Hủy phiếu kho</Badge>;
      case "CREATE":
        return <Badge variant="outline" className="border-blue-500 text-blue-500">Tạo mới</Badge>;
      case "UPDATE":
      case "UPDATE_CONFIG":
      case "UPDATE_PROFILE":
        return <Badge variant="outline" className="border-amber-500 text-amber-500">Cập nhật</Badge>;
      case "DELETE":
        return <Badge variant="destructive">Xóa</Badge>;
      default:
        return <Badge variant="secondary">{action}</Badge>;
    }
  };

  const formatTargetLabel = (targetType?: string, targetId?: number) => {
    if (!targetType) return "—";
    const labels: Record<string, string> = {
      borrow_records: "Phiếu mượn",
      borrow_drafts: "Phiếu nháp",
      exit_passes: "Phiếu mượn đối soát",
      fines: "Hồ sơ vi phạm",
      config_change_requests: "Đề xuất quy chế",
      system_configs: "Quy chế hệ thống",
      reservations: "Đặt trước",
      notifications: "Thông báo",
      users: "Tài khoản",
      books: "Sách",
      book_copies: "Bản sao QR",
      book_requests: "Phiếu đề xuất kho",
      system: "Hệ thống",
    };
    const label = labels[targetType] || targetType;
    return targetId ? `${label} #${targetId}` : label;
  };

  const formatJsonPreview = (raw?: string | null) => {
    if (!raw) return "Không có";
    try {
      return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      return raw;
    }
  };

  const handleExportExcel = () => {
    if (logs.length === 0) {
      toast.info("Chưa có dữ liệu nhật ký để xuất Excel.");
      return;
    }
    try {
      const rows = logs.map((log) => ({
        "Mã log": log.id,
        "Người thực hiện": log.user_name || "Hệ thống",
        "Email": log.user_email || "",
        "Vai trò": log.user_role || "",
        "Hành động": log.action || "",
        "Đối tượng": formatTargetLabel(log.target_type, log.target_id),
        "Chi tiết": log.details || "",
        "Kết quả": log.outcome === "failed" ? "Thất bại" : "Thành công",
        "Thời gian": log.created_at ? new Date(log.created_at).toLocaleString("vi-VN") : "",
      }));
      const workbook = XLSX.utils.book_new();
      const sheet = XLSX.utils.json_to_sheet(rows);
      XLSX.utils.book_append_sheet(workbook, sheet, "Nhat_Ky_Kiem_Toan");
      XLSX.writeFile(workbook, `Nhat_Ky_Kiem_Toan_${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast.success(`Đã xuất ${logs.length} dòng nhật ký ra file Excel!`);
    } catch (err) {
      console.error("Lỗi xuất Excel nhật ký:", err);
      toast.error("Không thể xuất file Excel nhật ký.");
    }
  };

  const handlePrint = () => {
    if (logs.length === 0) {
      toast.info("Chưa có dữ liệu nhật ký để in.");
      return;
    }
    window.print();
  };

  return (
    <>
      <div className="space-y-6 print:hidden">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Nhật ký hoạt động hệ thống</h1>
            <p className="text-muted-foreground">Theo dõi lịch sử thao tác nghiệp vụ và vận hành hệ thống.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <Button
              variant="outline"
              size="sm"
              onClick={handlePrint}
              disabled={loading || logs.length === 0}
              className="gap-1.5 text-xs h-9 cursor-pointer font-medium"
            >
              <Printer className="h-3.5 w-3.5" />
              In Nhật ký (A4)
            </Button>
            <Button
              size="sm"
              onClick={handleExportExcel}
              disabled={loading || logs.length === 0}
              className="gap-1.5 text-xs h-9 bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Xuất Excel kiểm toán
            </Button>
          </div>
        </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg flex items-center gap-2">
            <Activity className="h-5 w-5 text-primary" /> Nhật ký hệ thống gần đây
          </CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex justify-center py-8">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
            </div>
          ) : logs.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">Chưa có nhật ký hoạt động nào.</div>
          ) : (
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-16">ID</TableHead>
                    <TableHead>Người thực hiện</TableHead>
                    <TableHead>Hành động</TableHead>
                    <TableHead>Đối tượng</TableHead>
                    <TableHead>Chi tiết & Dữ liệu</TableHead>
                    <TableHead className="w-28 text-center">Kết quả</TableHead>
                    <TableHead className="w-40 text-right">Thời gian</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {logs.map((log) => (
                    <TableRow key={log.id}>
                      <TableCell className="font-medium">#{log.id}</TableCell>
                      <TableCell>
                        <div className="flex flex-col">
                          <span className="font-medium flex items-center gap-1">
                            <User className="h-3.5 w-3.5 text-muted-foreground" />
                            {log.user_name || "Hệ thống tự động"}
                          </span>
                          {log.user_email && <span className="text-xs text-muted-foreground">{log.user_email}</span>}
                        </div>
                      </TableCell>
                      <TableCell>{getActionBadge(log.action)}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatTargetLabel(log.target_type, log.target_id)}
                      </TableCell>
                      <TableCell className="max-w-md text-xs text-muted-foreground leading-snug space-y-1">
                        <div>{log.details || "—"}</div>
                        {(log.before_data || log.after_data) && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setSelectedDiffLog(log)}
                            className="h-6 px-2 text-[11px] gap-1"
                          >
                            <Eye className="h-3 w-3" /> Xem Trước / Sau
                          </Button>
                        )}
                      </TableCell>
                      <TableCell className="text-center">
                        <Badge variant="outline" className="text-[10px] font-mono">
                          {log.outcome || "success"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right text-xs text-muted-foreground">
                        <span className="flex items-center justify-end gap-1">
                          <Clock className="h-3 w-3" />
                          {new Date(log.created_at).toLocaleString("vi-VN")}
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={Boolean(selectedDiffLog)} onOpenChange={(open) => !open && setSelectedDiffLog(null)}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="font-display">Đối chiếu Dữ liệu Trước & Sau (#{selectedDiffLog?.id})</DialogTitle>
            <DialogDescription className="text-xs">
              {selectedDiffLog?.action} • {selectedDiffLog?.details}
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="space-y-1.5">
              <p className="font-semibold text-muted-foreground">Dữ liệu Trước thay đổi</p>
              <pre className="rounded-lg border bg-muted/40 p-3 text-[11px] font-mono overflow-x-auto max-h-72 whitespace-pre-wrap">
                {formatJsonPreview(selectedDiffLog?.before_data)}
              </pre>
            </div>
            <div className="space-y-1.5">
              <p className="font-semibold text-emerald-700 dark:text-emerald-300">Dữ liệu Sau thay đổi</p>
              <pre className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-[11px] font-mono overflow-x-auto max-h-72 whitespace-pre-wrap">
                {formatJsonPreview(selectedDiffLog?.after_data)}
              </pre>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setSelectedDiffLog(null)} className="text-xs">
              Đóng
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      </div>

      {/* OFFICIAL A4 AUDIT LOG PRINT TEMPLATE (Hidden on screen, visible when printing) */}
      <div className="hidden print:block w-full text-black bg-white p-0 space-y-3 font-serif text-xs leading-normal overflow-visible">
        <div className="flex justify-between items-start gap-4 border-b border-black pb-2.5">
          <div className="text-center w-[46%]">
            <p className="font-bold uppercase text-[11px]">THƯ VIỆN THÔNG MINH ATHENAEUM</p>
            <p className="text-[10px] italic">Phân hệ Kiểm toán & Nhật ký Hệ thống</p>
          </div>
          <div className="text-center w-[54%]">
            <p className="font-bold uppercase text-[11px]">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</p>
            <p className="font-bold text-[11px] underline underline-offset-4">Độc lập - Tự do - Hạnh phúc</p>
          </div>
        </div>

        <div className="text-center space-y-1 py-1">
          <h2 className="text-[14px] font-bold uppercase tracking-wide">
            BẢNG TRÍCH XUẤT NHẬT KÝ KIỂM TOÁN HỆ THỐNG
          </h2>
          <p className="text-[10.5px] italic">
            Ngày trích xuất: {new Date().toLocaleString("vi-VN")} • Người trích xuất: {user?.fullName || "Quản trị viên"} • Tổng số: {logs.length} bản ghi
          </p>
        </div>

        <table className="w-full table-fixed border-collapse border border-black text-[9.5px] leading-snug">
          <colgroup>
            <col style={{ width: "6%" }} />
            <col style={{ width: "12%" }} />
            <col style={{ width: "16%" }} />
            <col style={{ width: "15%" }} />
            <col style={{ width: "10%" }} />
            <col style={{ width: "33%" }} />
            <col style={{ width: "8%" }} />
          </colgroup>
          <thead>
            <tr className="bg-gray-100">
              <th className="border border-black px-1 py-1 text-center">ID</th>
              <th className="border border-black px-1 py-1 text-left">Thời gian</th>
              <th className="border border-black px-1 py-1 text-left">Người thực hiện</th>
              <th className="border border-black px-1 py-1 text-left">Hành động</th>
              <th className="border border-black px-1 py-1 text-left">Đối tượng</th>
              <th className="border border-black px-1 py-1 text-left">Chi tiết thao tác</th>
              <th className="border border-black px-1 py-1 text-center">Kết quả</th>
            </tr>
          </thead>
          <tbody>
            {logs.map((log) => (
              <tr key={log.id} className="break-inside-avoid">
                <td className="border border-black px-1 py-1 text-center font-mono break-all">#{log.id}</td>
                <td className="border border-black px-1 py-1 break-words">
                  {new Date(log.created_at).toLocaleString("vi-VN")}
                </td>
                <td className="border border-black px-1 py-1 break-words [overflow-wrap:anywhere]">
                  <div className="font-semibold">{log.user_name || "Hệ thống"}</div>
                  {log.user_email && <div className="text-[8.5px] text-gray-700">{log.user_email}</div>}
                </td>
                <td className="border border-black px-1 py-1 font-mono break-words [overflow-wrap:anywhere]">{log.action}</td>
                <td className="border border-black px-1 py-1 break-words">
                  {formatTargetLabel(log.target_type, log.target_id)}
                </td>
                <td className="border border-black px-1 py-1 break-words [overflow-wrap:anywhere]">{log.details || "—"}</td>
                <td className="border border-black px-1 py-1 text-center break-words">
                  {log.outcome === "failed" ? "Thất bại" : "Thành công"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="grid grid-cols-2 gap-8 pt-6 text-center text-[11px] break-inside-avoid">
          <div>
            <p className="font-bold uppercase">Người lập biểu</p>
            <p className="italic text-[10px]">(Ký và ghi rõ họ tên)</p>
            <p className="mt-14 font-semibold">{user?.fullName || ""}</p>
          </div>
          <div>
            <p className="font-bold uppercase">Xác nhận của Chủ thư viện / Giám đốc</p>
            <p className="italic text-[10px]">(Ký, đóng dấu và ghi rõ họ tên)</p>
          </div>
        </div>
      </div>
    </>
  );
}
