import { useState, useEffect } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Search, Mail, Phone, Lock, Unlock, CheckCircle, XCircle, CalendarPlus, UserPlus, Loader2, Eye, EyeOff } from "lucide-react";
import api from "@/services/api";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";

import { useConfirm } from "@/hooks/use-confirm";
import { isValidEmail, isValidPhone, sanitizePhoneInput, validateEmailInput, validatePhoneInput } from "@/lib/validators";

interface User {
  id: number;
  full_name: string;
  email: string;
  role: string;
  phone?: string;
  avatar_url?: string;
  card_number?: string;
  status: "active" | "locked" | "pending";
  suspended_until?: string | null;
  overdue_count?: number;
  pending_remediation_count?: number;
  created_at: string;
}

const statusMap: Record<string, { label: string; cls: string }> = {
  active: { label: "Hoạt động", cls: "bg-success/15 text-success border-success/20" },
  locked: { label: "Đã khóa", cls: "bg-destructive/15 text-destructive border-destructive/20" },
  pending: { label: "Chờ duyệt", cls: "bg-warning/15 text-warning border-warning/30" },
};

export default function ReadersPage() {
  const [readersList, setReadersList] = useState<User[]>([]);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);
  const { user } = useAuth();
  const canManage = user?.role === "admin" || user?.role === "librarian";
  const { confirm, ConfirmDialogComponent } = useConfirm();

  // State tạo nhanh tài khoản Độc giả tại quầy
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newFullName, setNewFullName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);

  const handleCreateReader = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFullName.trim() || !newEmail.trim() || !newPassword.trim()) {
      toast.error("Vui lòng nhập đầy đủ họ tên, email và mật khẩu!");
      return;
    }
    const emailErr = validateEmailInput(newEmail);
    if (emailErr) {
      toast.error(emailErr);
      return;
    }
    const phoneErr = validatePhoneInput(newPhone, false);
    if (phoneErr) {
      toast.error(phoneErr);
      return;
    }
    if (newPassword.trim().length < 6) {
      toast.error("Mật khẩu phải có tối thiểu 6 ký tự!");
      return;
    }

    setCreating(true);
    try {
      const res = await api.post("/users", {
        fullName: newFullName.trim(),
        email: newEmail.trim(),
        phone: newPhone.trim() || undefined,
        password: newPassword.trim(),
        role: "reader",
      });
      toast.success(
        res.data?.message ||
          `Cấp tài khoản Độc giả "${newFullName.trim()}" thành công!`
      );
      setCreateOpen(false);
      setNewFullName("");
      setNewEmail("");
      setNewPhone("");
      setNewPassword("");
      fetchReaders();
    } catch (error: any) {
      toast.error(
        error?.response?.data?.message || "Không thể tạo tài khoản độc giả lúc này"
      );
    } finally {
      setCreating(false);
    }
  };

  const fetchReaders = async () => {
    setLoading(true);
    try {
      const response = await api.get("/users");
      // Chỉ lọc các tài khoản có vai trò Độc giả để hiển thị ở trang này
      const readers = response.data.filter((u: User) => u.role === "reader");
      setReadersList(readers);
    } catch (error) {
      console.error("Lỗi khi tải độc giả:", error);
      toast.error("Không thể tải danh sách độc giả");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchReaders();
  }, []);

  const handleUpdateStatus = (
    id: number,
    fullName: string,
    newStatus: string,
    isPendingRejection = false
  ) => {
    const actionName = newStatus === "active"
      ? "mở khóa / duyệt cấp thẻ"
      : isPendingRejection
        ? "từ chối hồ sơ đăng ký"
        : "khóa thẻ";
    const title = newStatus === "active"
      ? "Xác nhận duyệt/mở khóa thẻ"
      : isPendingRejection
        ? "Xác nhận từ chối hồ sơ đăng ký"
        : "Xác nhận khóa thẻ";
    
    confirm({
      title: title,
      description: `Bạn có đồng ý chấp nhận ${actionName} cho độc giả "${fullName}" không? Hệ thống sẽ gửi email thông báo tự động tới độc giả.`,
      confirmText: "Đồng ý",
      cancelText: "Hủy",
      variant: newStatus === "locked" ? "destructive" : "default",
      onConfirm: async () => {
        try {
          const res = await api.put(`/users/${id}/status`, { status: newStatus });
          toast.success(res.data?.message || "Cập nhật trạng thái độc giả thành công!");
          fetchReaders();
        } catch (error) {
          console.error("Lỗi khi cập nhật trạng thái:", error);
          toast.error("Lỗi khi cập nhật trạng thái");
        }
      }
    });
  };

  const handleRenewCard = (id: number, fullName: string) => {
    confirm({
      title: "Gia hạn thẻ thư viện (+4 năm)",
      description: `Xác nhận gia hạn thêm 4 năm sử dụng thẻ thư viện cho độc giả "${fullName}"?`,
      confirmText: "Gia hạn thẻ",
      cancelText: "Hủy",
      variant: "default",
      onConfirm: async () => {
        try {
          const res = await api.put(`/users/${id}/renew-card`, { years: 4 });
          toast.success(res.data?.message || "Gia hạn thẻ thư viện thành công!");
          fetchReaders();
        } catch (error: any) {
          toast.error(error?.response?.data?.message || "Không thể gia hạn thẻ thư viện lúc này");
        }
      }
    });
  };

  const filtered = readersList.filter((u) =>
    [u.full_name, u.email, u.card_number].join(" ").toLowerCase().includes(q.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-4">
        {[
          { label: "Tổng độc giả", value: readersList.length.toString(), sub: "Hồ sơ độc giả đã đăng ký" },
          { label: "Đang hoạt động", value: readersList.filter(u => u.status === 'active').length.toString(), sub: "Độc giả được mượn sách" },
          { label: "Chờ duyệt thẻ", value: readersList.filter(u => u.status === 'pending').length.toString(), sub: "Đăng ký thẻ mới" },
          { label: "Thẻ đang khóa", value: readersList.filter(u => u.status === 'locked').length.toString(), sub: "Khóa quản trị bởi thủ thư/admin" },
        ].map((s) => (
          <Card key={s.label}>
            <CardContent className="p-5">
              <p className="text-xs uppercase tracking-wider text-muted-foreground">{s.label}</p>
              <p className="mt-2 font-display text-3xl font-semibold">{s.value}</p>
              <p className="mt-1 text-xs text-muted-foreground">{s.sub}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardContent className="p-0">
          <div className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between md:p-5">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input placeholder="Tìm theo tên độc giả, email, số thẻ…" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" />
            </div>
            {canManage && (
              <Button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="gap-1.5 shrink-0 cursor-pointer"
              >
                <UserPlus className="h-4 w-4" />
                Cấp tài khoản Độc giả
              </Button>
            )}
          </div>

          {loading ? (
            <div className="flex justify-center py-12">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40">
                  <TableHead>Họ và tên</TableHead>
                  <TableHead>Mã số thẻ</TableHead>
                  <TableHead>Thông tin liên hệ</TableHead>
                  <TableHead>Trạng thái thẻ</TableHead>
                  <TableHead className="w-40 text-right">Hành động</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <Avatar className="h-9 w-9">
                          <AvatarFallback className="bg-primary/15 text-primary text-xs font-semibold">
                            {r.full_name.split(" ").slice(-1)[0][0]}
                          </AvatarFallback>
                        </Avatar>
                        <div>
                          <p className="font-medium text-sm">{r.full_name}</p>
                          <p className="text-xs text-muted-foreground">
                            Đăng ký {new Date(r.created_at).toLocaleDateString("vi-VN")}
                          </p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{r.card_number || "Chưa cấp"}</TableCell>
                    <TableCell>
                      <div className="space-y-0.5">
                        <p className="flex items-center gap-1.5 text-xs">
                          <Mail className="h-3 w-3 text-muted-foreground" /> {r.email}
                        </p>
                        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Phone className="h-3 w-3" /> {r.phone || "Không có"}
                        </p>
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge variant="outline" className={statusMap[r.status]?.cls || ""}>
                          {statusMap[r.status]?.label || r.status}
                        </Badge>
                        {Number(r.overdue_count || 0) > 0 && (
                          <Badge variant="destructive" className="text-[10px]">
                            Quá hạn ({r.overdue_count})
                          </Badge>
                        )}
                        {r.suspended_until && new Date(r.suspended_until).getTime() > Date.now() && (
                          <Badge variant="outline" className="text-[10px] border-amber-500/40 text-amber-700 dark:text-amber-300">
                            Đình chỉ đến {new Date(r.suspended_until).toLocaleDateString("vi-VN")}
                          </Badge>
                        )}
                        {Number(r.pending_remediation_count || 0) > 0 && (
                          <Badge variant="outline" className="text-[10px] border-orange-500/40 text-orange-700 dark:text-orange-300">
                            Chờ khắc phục ({r.pending_remediation_count})
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      {canManage ? (
                        <div className="flex items-center justify-end gap-2">
                          {r.status === "pending" && (
                            <>
                              <Button
                                size="sm"
                                className="bg-success text-success-foreground hover:bg-success/90 h-8 gap-1"
                                onClick={() => handleUpdateStatus(r.id, r.full_name, "active")}
                              >
                                <CheckCircle className="h-3.5 w-3.5" /> Duyệt cấp thẻ
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="border-destructive hover:bg-destructive/10 text-destructive h-8 gap-1"
                                onClick={() => handleUpdateStatus(r.id, r.full_name, "locked", true)}
                              >
                                <XCircle className="h-3.5 w-3.5" /> Từ chối
                              </Button>
                            </>
                          )}
                          {r.status === "active" && (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                className="border-primary/40 hover:bg-primary/10 text-primary h-8 gap-1"
                                onClick={() => handleRenewCard(r.id, r.full_name)}
                              >
                                <CalendarPlus className="h-3.5 w-3.5" /> Gia hạn thẻ
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="border-destructive hover:bg-destructive/10 text-destructive h-8 gap-1"
                                onClick={() => handleUpdateStatus(r.id, r.full_name, "locked")}
                              >
                                <Lock className="h-3.5 w-3.5" /> Khóa thẻ
                              </Button>
                            </>
                          )}
                          {r.status === "locked" && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="border-success hover:bg-success/10 text-success h-8 gap-1"
                              onClick={() => handleUpdateStatus(r.id, r.full_name, "active")}
                            >
                              <Unlock className="h-3.5 w-3.5" /> Mở khóa thẻ
                            </Button>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">Chỉ xem</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      {/* Modal tạo nhanh tài khoản Độc giả tại quầy */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle className="font-display flex items-center gap-2">
              <UserPlus className="h-5 w-5 text-primary" />
              Cấp nhanh tài khoản Độc giả tại quầy
            </DialogTitle>
            <DialogDescription className="text-xs">
              Tài khoản Độc giả mới sẽ được kích hoạt ngay lập tức, tự động cấp mã thẻ <span className="font-mono font-semibold">LIB-RD-...</span> (hạn sử dụng 4 năm) và gửi thông tin qua email.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateReader} className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label htmlFor="reader-fullname">Họ và tên độc giả *</Label>
              <Input
                id="reader-fullname"
                value={newFullName}
                onChange={(e) => setNewFullName(e.target.value)}
                placeholder="VD: Nguyễn Minh Anh"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="reader-email">Email đăng nhập *</Label>
              <Input
                id="reader-email"
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="VD: minhanh@student.edu.vn"
                required
              />
              {newEmail && !isValidEmail(newEmail) && (
                <p className="text-[11px] text-destructive mt-1">
                  Email không đúng định dạng (Ví dụ: user@example.com)
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="reader-phone">Số điện thoại (tùy chọn)</Label>
              <Input
                id="reader-phone"
                type="tel"
                maxLength={10}
                value={newPhone}
                onChange={(e) => setNewPhone(sanitizePhoneInput(e.target.value))}
                placeholder="Số điện thoại (10 chữ số, VD: 0912345678)"
              />
              <p className="text-[11px] text-muted-foreground mt-1">
                Chỉ nhập số, không được ghi chữ
              </p>
              {newPhone && !isValidPhone(newPhone) && (
                <p className="text-[11px] text-destructive mt-0.5">
                  Số điện thoại phải gồm 10 chữ số, bắt đầu bằng 0
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="reader-password">Mật khẩu mặc định (tối thiểu 6 ký tự) *</Label>
              <div className="relative">
                <Input
                  id="reader-password"
                  type={showNewPassword ? "text" : "password"}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Nhập mật khẩu khởi tạo cho độc giả"
                  className="pr-10"
                  minLength={6}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowNewPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                  aria-label={showNewPassword ? "Ẩn mật khẩu" : "Hiện mật khẩu"}
                >
                  {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {newPassword && newPassword.trim().length < 6 && (
                <p className="text-[11px] text-destructive mt-1">
                  Mật khẩu phải có tối thiểu 6 ký tự
                </p>
              )}
            </div>
            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
                disabled={creating}
              >
                Hủy
              </Button>
              <Button type="submit" disabled={creating} className="gap-1.5 cursor-pointer">
                {creating && <Loader2 className="h-4 w-4 animate-spin" />}
                Tạo tài khoản &amp; Cấp thẻ
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {ConfirmDialogComponent}
    </div>
  );
}
