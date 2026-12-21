import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  BookOpen, Users, ArrowRightLeft, AlertTriangle, TrendingUp, Sparkles,
  ArrowUpRight, ArrowDownRight, QrCode, Clock, BookMarked, Wallet, Award,
  Shield, BarChart3, Crown, RefreshCw, Activity, ShieldCheck, Zap, ClipboardCheck,
  CheckCircle2
} from "lucide-react";
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  BarChart, Bar,
} from "recharts";
import api from "@/services/api";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { SmartDemandForecastPanel } from "@/components/smart-demand-forecast-panel";

interface DashboardData {
  stats: {
    totalBooks: number;
    totalCopies: number;
    activeReaders: number;
    currentlyBorrowing: number;
    activeReservations: number;
    overdueCount: number;
    suspendedReadersCount?: number;
    pendingRemediationCount?: number;
    unpaidFinesSum: number;
  };
  popularBooks: Array<{ id: number; title: string; author_name: string; borrow_count: number }>;
  borrowTrends: Array<{ month: string; count: number }>;
  recentTransactions: Array<{ id: number; borrow_date: string; status: string; reader_name: string; book_title: string }>;
  unpaidFinesList?: Array<{
    id: number;
    amount: number;
    reason: string;
    violation_type?: string;
    severity?: string;
    remediation_status?: string;
    created_at: string;
    user_id: number;
    reader_name: string;
    card_number: string;
    book_title?: string;
  }>;
}

function getTimeBasedGreeting(): string {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 11) return "Chào buổi sáng";
  if (hour >= 11 && hour < 14) return "Chào buổi trưa";
  if (hour >= 14 && hour < 18) return "Chào buổi chiều";
  return "Chào buổi tối";
}

export default function Dashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);

  // Các trạng thái dữ liệu riêng cho giao diện Độc giả
  const [readerHistory, setReaderHistory] = useState<any[]>([]);
  const [readerFines, setReaderFines] = useState<any[]>([]);
  const [readerReservations, setReaderReservations] = useState<any[]>([]);
  const [readerCirculationStatus, setReaderCirculationStatus] = useState<any>(null);
  const [renewingId, setRenewingId] = useState<number | null>(null);

  const handleQuickRenewDashboard = async (borrowRecordId: number) => {
    setRenewingId(borrowRecordId);
    try {
      const res = await api.post("/borrow/renew", { borrowRecordId });
      toast.success(res.data?.message || "Gia hạn nhanh +7 ngày thành công!");
      await fetchReaderData();
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Không thể gia hạn cuốn sách này");
    } finally {
      setRenewingId(null);
    }
  };

  const fetchLibrarianStats = async () => {
    try {
      const response = await api.get("/reports/dashboard");
      setData(response.data);
    } catch (error) {
      console.error("Lỗi khi lấy dữ liệu thống kê:", error);
      toast.error("Không thể tải thông tin thống kê hệ thống");
    } finally {
      setLoading(false);
    }
  };

  const fetchReaderData = async () => {
    try {
      const [historyRes, finesRes, resRes, statusRes] = await Promise.all([
        api.get("/borrow/records"),
        api.get("/fines"),
        api.get("/reservations"),
        api.get("/fines/circulation-status").catch(() => null)
      ]);
      setReaderHistory(historyRes.data);
      setReaderFines(finesRes.data);
      setReaderReservations(resRes.data);
      if (statusRes?.data) {
        setReaderCirculationStatus(statusRes.data);
      }
    } catch (error) {
      console.error("Lỗi khi tải thông tin độc giả:", error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (user?.role === "admin" || user?.role === "librarian" || user?.role === "owner") {
      fetchLibrarianStats();
    } else if (user?.role === "reader") {
      fetchReaderData();
    }
  }, [user]);

  const isStaffOrOwner = user?.role === "admin" || user?.role === "librarian" || user?.role === "owner";
  const isOwner = user?.role === "owner";

  if (loading) {
    return (
      <div className="flex h-96 items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  // Hiển thị trang Tổng quan cho Thủ thư / Quản trị viên / Chủ thư viện
  if (isStaffOrOwner && data) {
    const { stats, popularBooks, borrowTrends, recentTransactions } = data;

    const rolePastel = isOwner
      ? {
          cardBg: "from-[#FFF9ED] via-[#FFFDF8] to-[#FDF3E3] border-[#F5E2B8] dark:from-[#2C2114] dark:via-[#241B10] dark:to-[#1E160D] dark:border-[#4B371E]",
          topLine: "from-amber-400 via-yellow-500 to-amber-300",
          badgeCls: "bg-amber-500/15 text-[#92400E] dark:text-amber-300 border-amber-400/40",
          titleAccent: "text-[#B45309] dark:text-amber-400",
          descColor: "text-[#78350F]/85 dark:text-amber-100/80",
          primaryBtn: "bg-[#B45309] hover:bg-[#92400E] text-white shadow-xs",
          outlineBtn: "bg-white/80 hover:bg-white text-[#92400E] border-[#F5E2B8] dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-200",
          watermarkCls: "text-amber-600/[0.07]",
          label: "👑 Trung tâm Điều hành Ban Giám đốc",
        }
      : user?.role === "admin"
      ? {
          cardBg: "from-[#F2F1FD] via-[#F8F7FE] to-[#E9E7FA] border-[#D5D2F6] dark:from-[#1E1B2E] dark:via-[#181625] dark:to-[#141220] dark:border-[#383353]",
          topLine: "from-indigo-400 via-purple-500 to-indigo-300",
          badgeCls: "bg-indigo-500/15 text-[#3730A3] dark:text-indigo-300 border-indigo-400/40",
          titleAccent: "text-[#4338CA] dark:text-indigo-400",
          descColor: "text-[#312E81]/85 dark:text-indigo-100/80",
          primaryBtn: "bg-[#4338CA] hover:bg-[#3730A3] text-white shadow-xs",
          outlineBtn: "bg-white/80 hover:bg-white text-[#3730A3] border-[#D5D2F6] dark:bg-indigo-950/40 dark:border-indigo-800 dark:text-indigo-200",
          watermarkCls: "text-indigo-600/[0.07]",
          label: "🛡️ Quản trị IT & An ninh Hệ thống",
        }
      : {
          cardBg: "from-[#EDF7F2] via-[#F5FAF7] to-[#E2F2E9] border-[#C3E6D2] dark:from-[#132A1F] dark:via-[#162F23] dark:to-[#0F2219] dark:border-[#1E4332]",
          topLine: "from-emerald-400 via-teal-500 to-emerald-300",
          badgeCls: "bg-emerald-600/15 text-[#14532D] dark:text-emerald-300 border-emerald-400/40",
          titleAccent: "text-[#14532D] dark:text-emerald-400",
          descColor: "text-[#164E2E]/85 dark:text-emerald-100/80",
          primaryBtn: "bg-[#1E5739] hover:bg-[#143D27] text-white shadow-xs",
          outlineBtn: "bg-white/80 hover:bg-white text-[#14532D] border-[#C3E6D2] dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-200",
          watermarkCls: "text-emerald-600/[0.07]",
          label: "📖 Nghiệp vụ Bàn Lưu thông Thủ thư",
        };

    return (
      <div className="space-y-6">
        {/* Hero strip */}
        <Card className={`overflow-hidden border bg-gradient-to-br ${rolePastel.cardBg} text-foreground shadow-xs relative rounded-2xl`}>
          {/* Subtle Luxury Top Accent Line */}
          <div className={`h-1 w-full bg-gradient-to-r ${rolePastel.topLine}`} />

          {/* Faint Decorative Background Watermark */}
          <Sparkles className={`pointer-events-none absolute -right-6 -bottom-6 h-44 w-44 ${rolePastel.watermarkCls} select-none -rotate-12`} />

          <CardContent className="relative flex flex-col gap-4 p-5 sm:p-6 md:flex-row md:items-center md:justify-between">
            <div className="space-y-2">
              <Badge
                variant="outline"
                className={`font-semibold text-xs px-2.5 py-0.5 rounded-full shadow-2xs gap-1.5 ${rolePastel.badgeCls}`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                {rolePastel.label}
              </Badge>

              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground leading-snug">
                {getTimeBasedGreeting()},{" "}
                <span className={`${rolePastel.titleAccent} font-bold`}>
                  {isOwner
                    ? `Giám đốc ${user?.fullName}`
                    : user?.role === "admin"
                    ? `Quản trị viên ${user?.fullName}`
                    : `Thủ thư ${user?.fullName}`}
                </span>!
              </h2>

              <p className={`max-w-2xl text-xs sm:text-sm ${rolePastel.descColor} leading-relaxed`}>
                {isOwner
                  ? `Tổng quan toàn diện: ${stats.totalCopies} cuốn sách, ${stats.activeReaders} độc giả, ${stats.currentlyBorrowing} lượt đang lưu thông, ${stats.overdueCount} quá hạn, ${stats.suspendedReadersCount || 0} thẻ tạm ngưng và ${stats.pendingRemediationCount || 0} sách chờ khắc phục.`
                  : user?.role === "admin"
                    ? `Hạ tầng IT vận hành ổn định: ${stats.totalBooks} đầu sách (${stats.totalCopies} bản sao), ${stats.activeReaders} tài khoản độc giả và toàn bộ nhật ký hoạt động được ghi nhận an toàn.`
                    : `Bàn lưu thông hôm nay ghi nhận đang có ${stats.currentlyBorrowing} lượt mượn sách hoạt động, ${stats.overdueCount} lượt quá hạn và ${stats.pendingRemediationCount || 0} hồ sơ chờ khắc phục.`}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0 pt-1 md:pt-0">
              {isOwner ? (
                <>
                  <Button size="default" onClick={() => navigate("/book-requests")} className={`gap-2 shadow-xs font-semibold ${rolePastel.primaryBtn} h-9 sm:h-10 px-4`}>
                    <ClipboardCheck className="h-4 w-4" /> Duyệt Phiếu Kho
                  </Button>
                  <Button size="default" variant="outline" onClick={() => navigate("/settings")} className={`gap-2 border hover:bg-muted font-medium ${rolePastel.outlineBtn} h-9 sm:h-10 px-4`}>
                    <Shield className="h-4 w-4" /> Phê duyệt Quy chế
                  </Button>
                  <Button size="default" variant="outline" onClick={() => navigate("/reports")} className={`gap-2 border hover:bg-muted font-medium ${rolePastel.outlineBtn} h-9 sm:h-10 px-4`}>
                    <BarChart3 className="h-4 w-4" /> Báo cáo quản trị
                  </Button>
                </>
              ) : user?.role === "admin" ? (
                <>
                  <Button size="default" onClick={() => navigate("/accounts")} className={`gap-2 shadow-xs font-semibold ${rolePastel.primaryBtn} h-9 sm:h-10 px-4`}>
                    <ShieldCheck className="h-4 w-4" /> Quản lý tài khoản
                  </Button>
                  <Button size="default" variant="outline" onClick={() => navigate("/book-requests")} className={`gap-2 border hover:bg-muted font-medium ${rolePastel.outlineBtn} h-9 sm:h-10 px-4`}>
                    <ClipboardCheck className="h-4 w-4" /> Giám sát Kho sách
                  </Button>
                  <Button size="default" variant="outline" onClick={() => navigate("/activity-logs")} className={`gap-2 border hover:bg-muted font-medium ${rolePastel.outlineBtn} h-9 sm:h-10 px-4`}>
                    <Activity className="h-4 w-4" /> Nhật ký hoạt động
                  </Button>
                </>
              ) : (
                <>
                  <Button size="default" onClick={() => navigate("/borrow")} className={`gap-2 shadow-xs font-semibold ${rolePastel.primaryBtn} h-9 sm:h-10 px-4`}>
                    <Zap className="h-4 w-4" /> Quầy Đa Năng Mượn / Trả
                  </Button>
                  <Button size="default" variant="outline" onClick={() => navigate("/books")} className={`gap-2 border hover:bg-muted font-medium ${rolePastel.outlineBtn} h-9 sm:h-10 px-4`}>
                    <BookOpen className="h-4 w-4" /> Kho Sách & Mã QR
                  </Button>
                </>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Stats Grid */}
        <div className="grid gap-3 sm:gap-4 grid-cols-2 lg:grid-cols-4">
          {[
            { label: "Tổng đầu sách", value: stats.totalBooks.toLocaleString("vi-VN"), icon: BookOpen, accent: "var(--chart-1)", sub: `${stats.totalCopies} cuốn tồn kho` },
            { label: "Độc giả hoạt động", value: stats.activeReaders.toLocaleString("vi-VN"), icon: Users, accent: "var(--chart-4)", sub: "Đã kích hoạt tài khoản" },
            { label: "Đang mượn sách", value: stats.currentlyBorrowing.toString(), icon: ArrowRightLeft, accent: "var(--chart-3)", sub: `${stats.overdueCount} trễ hạn` },
            { label: "Đặt trước chờ sách", value: stats.activeReservations.toString(), icon: Clock, accent: "var(--chart-2)", sub: "Đang xếp hàng đợi" }
          ].map((s, idx) => (
            <Card
              key={idx}
              className={`relative overflow-hidden ${idx % 2 === 0 ? "animate-float-slow" : "animate-float-reverse"}`}
              style={{ animationDelay: `${idx * -1.5}s` }}
            >
              <div className="absolute inset-x-0 top-0 h-1" style={{ background: `linear-gradient(90deg, ${s.accent}, transparent)` }} />
              <CardContent className="p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs uppercase tracking-wider text-muted-foreground">{s.label}</span>
                  <div className="h-9 w-9 rounded-md grid place-items-center" style={{ background: `color-mix(in oklab, ${s.accent} 14%, transparent)`, color: s.accent }}>
                    <s.icon className="h-4 w-4" />
                  </div>
                </div>
                <p className="mt-3 font-display text-3xl font-semibold tracking-tight">{s.value}</p>
                <div className="mt-2 flex items-center gap-1 text-[11px] text-muted-foreground">
                  <span>{s.sub}</span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Dự Báo Nhu Cầu & Cảnh Báo Nhập Sách Bằng AI (Thủ thư vận hành kho; Chủ thư viện giám sát) */}
        {user?.role !== "admin" && <SmartDemandForecastPanel />}

        {/* Charts & Popular */}
        <div className="grid gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle className="font-display">Xu hướng giao dịch mượn sách</CardTitle>
                <p className="mt-1 text-xs text-muted-foreground">Tần suất mượn sách theo các tháng gần đây</p>
              </div>
              <Badge variant="outline" className="gap-1 text-xs">
                <TrendingUp className="h-3 w-3 text-success" /> Hoạt động ổn định
              </Badge>
            </CardHeader>
            <CardContent>
              {borrowTrends.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-20">Chưa có dữ liệu thống kê biểu đồ</p>
              ) : (
                <ResponsiveContainer width="100%" height={280}>
                  <AreaChart data={borrowTrends}>
                    <defs>
                      <linearGradient id="borrowGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.4} />
                        <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                    <XAxis dataKey="month" stroke="var(--muted-foreground)" fontSize={11} />
                    <YAxis stroke="var(--muted-foreground)" fontSize={11} />
                    <Tooltip contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 8 }} />
                    <Area type="monotone" dataKey="count" stroke="var(--chart-1)" name="Lượt mượn" strokeWidth={2} fill="url(#borrowGrad)" />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>

          <Card className="flex flex-col">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="font-display text-base">Vi phạm & Chờ khắc phục</CardTitle>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Quá hạn: <strong className="text-destructive font-bold">{stats.overdueCount || 0}</strong> • Đình chỉ:{" "}
                    <strong className="text-amber-600 font-bold">{stats.suspendedReadersCount || 0}</strong> • Chờ khắc phục:{" "}
                    <strong className="text-orange-600 font-bold">{stats.pendingRemediationCount || 0}</strong>
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => navigate("/fines")}
                  className="text-xs h-7 text-primary hover:text-primary gap-1 px-2"
                >
                  Sổ kỷ luật <ArrowUpRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </CardHeader>
            <CardContent className="flex-1 flex flex-col justify-between pt-1 pb-4">
              {!data.unpaidFinesList || data.unpaidFinesList.length === 0 ? (
                <div className="py-12 text-center text-xs text-muted-foreground">
                  <AlertTriangle className="h-8 w-8 text-muted-foreground/30 mx-auto mb-1.5" />
                  <p>Không có hồ sơ quá hạn hoặc chờ khắc phục</p>
                </div>
              ) : (
                <div className="space-y-2 max-h-[200px] overflow-y-auto pr-1">
                  {data.unpaidFinesList.map((f) => {
                    const isPendingRem = f.remediation_status === "pending_remediation" || f.violation_type === "damaged" || f.violation_type === "lost";
                    return (
                      <div
                        key={f.id}
                        onClick={() => navigate("/fines")}
                        className="p-2 rounded-lg border bg-muted/20 hover:bg-destructive/5 hover:border-destructive/30 transition cursor-pointer flex items-center justify-between text-xs gap-2"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold truncate text-foreground flex items-center gap-1.5">
                            <span>{f.reader_name}</span>
                            <span className="font-mono text-[10px] text-muted-foreground">({f.card_number})</span>
                          </p>
                          <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                            {f.book_title ? `Sách: ${f.book_title}` : f.reason}
                          </p>
                        </div>
                        <Badge
                          variant={isPendingRem ? "outline" : "destructive"}
                          className={`text-[10px] font-semibold shrink-0 py-0.5 ${
                            isPendingRem ? "border-orange-500/40 text-orange-700 dark:text-orange-300" : ""
                          }`}
                        >
                          {isPendingRem ? "Chờ khắc phục" : "Đang quá hạn"}
                        </Badge>
                      </div>
                    );
                  })}
                </div>
              )}

              <Button
                variant="outline"
                size="sm"
                className="w-full text-xs h-8 gap-1.5 mt-3 border-destructive/20 text-destructive hover:bg-destructive/10"
                onClick={() => navigate("/fines")}
              >
                <AlertTriangle className="h-3.5 w-3.5" /> Mở Sổ Vi Phạm & Kỷ Luật Mượn
              </Button>
            </CardContent>
          </Card>
        </div>

        {/* Popular & Recent */}
        <div className="grid gap-6 lg:grid-cols-5">
          <Card className="lg:col-span-3">
            <CardHeader>
              <CardTitle className="font-display">Đầu sách được mượn nhiều nhất</CardTitle>
              <p className="mt-1 text-xs text-muted-foreground">Bản xếp hạng các đầu sách yêu thích của độc giả</p>
            </CardHeader>
            <CardContent>
              {popularBooks.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-20">Chưa ghi nhận lượt mượn nào</p>
              ) : (
                <ResponsiveContainer width="100%" height={280}>
                  <BarChart data={popularBooks} layout="vertical" margin={{ left: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
                    <XAxis type="number" stroke="var(--muted-foreground)" fontSize={11} />
                    <YAxis type="category" dataKey="title" stroke="var(--muted-foreground)" fontSize={11} width={130} />
                    <Tooltip contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 8 }} />
                    <Bar dataKey="borrow_count" name="Số lượt mượn" fill="var(--chart-4)" radius={[0, 6, 6, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>

          <Card className="lg:col-span-2">
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="font-display">Hoạt động vừa diễn ra</CardTitle>
              <Button variant="ghost" size="sm" onClick={() => navigate("/borrow")} className="text-xs">Xem chi tiết</Button>
            </CardHeader>
            <CardContent className="space-y-3">
              {recentTransactions.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-10">Chưa có giao dịch mượn trả nào</p>
              ) : (
                recentTransactions.slice(0, 5).map((t) => (
                  <div key={t.id} className="flex items-start gap-3 rounded-md border border-border/60 p-3 hover:bg-accent/30 transition">
                    <div className={`mt-0.5 h-2 w-2 rounded-full ${t.status === "borrowing" ? "bg-primary animate-pulse" : "bg-success"}`} />
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-semibold truncate">{t.book_title}</p>
                      <p className="text-[10px] text-muted-foreground truncate">{t.reader_name}</p>
                    </div>
                    <Badge variant={t.status === "borrowing" ? "default" : "secondary"} className="text-[9px]">
                      {t.status === "borrowing" ? "Đang mượn" : "Đã trả"}
                    </Badge>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  // Hiển thị trang Tổng quan cho Độc giả
  const isDateOverdue = (dueDateStr: string) => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const due = new Date(dueDateStr);
    due.setHours(0, 0, 0, 0);
    return today.getTime() > due.getTime();
  };

  const getDaysDiff = (dueDateStr: string) => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const due = new Date(dueDateStr);
    due.setHours(0, 0, 0, 0);
    return Math.round((due.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
  };

  const activeBorrows = readerHistory.filter(h => h.status === 'borrowing');
  const overdueActiveBorrows = activeBorrows.filter(b => isDateOverdue(b.due_date));
  const resolvedViolationsCount = readerFines.filter(f => f.status === 'paid').length;

  const activeReservationsCount = readerReservations.filter(r => r.status === 'pending' || r.status === 'ready').length;

  const readerPastel = {
    cardBg: "from-[#FFF2E8] via-[#FFF8F2] to-[#FFE7D6] border-[#FCD8BD] dark:from-[#2B1B14] dark:via-[#241711] dark:to-[#1F130E] dark:border-[#4A2B1D]",
    topLine: "from-orange-400 via-amber-500 to-orange-300",
    badgeCls: "bg-orange-500/15 text-[#9C4B00] dark:text-orange-300 border-orange-400/35",
    titleAccent: "text-[#C05621] dark:text-orange-400",
    descColor: "text-[#7C3A18]/85 dark:text-orange-100/80",
    primaryBtn: "bg-[#C05621] hover:bg-[#9C4215] text-white shadow-xs",
    outlineBtn: "bg-white/80 hover:bg-white text-[#9C4B00] border-[#FCD8BD] dark:bg-orange-950/40 dark:border-orange-800 dark:text-orange-200",
    watermarkCls: "text-orange-600/[0.07]",
  };

  return (
    <div className="space-y-6">
      {/* Hero Strip for Reader */}
      <Card className={`overflow-hidden border bg-gradient-to-br ${readerPastel.cardBg} text-foreground shadow-xs relative rounded-2xl`}>
        {/* Subtle Luxury Top Accent Line */}
        <div className={`h-1 w-full bg-gradient-to-r ${readerPastel.topLine}`} />

        {/* Faint Decorative Background Watermark */}
        <BookOpen className={`pointer-events-none absolute -right-6 -bottom-6 h-44 w-44 ${readerPastel.watermarkCls} select-none -rotate-12`} />

        <CardContent className="relative flex flex-col gap-4 p-5 sm:p-6 md:flex-row md:items-center md:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className={`font-semibold text-xs px-2.5 py-0.5 rounded-full shadow-2xs gap-1.5 ${readerPastel.badgeCls}`}>
                <BookOpen className="h-3.5 w-3.5" />
                <span>Thẻ độc giả Athenaeum</span>
              </Badge>
              {readerCirculationStatus?.eligibleToBorrow && (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300 bg-emerald-500/15 px-2 py-0.5 rounded-full border border-emerald-500/30">
                  <CheckCircle2 className="h-3 w-3" /> Thẻ kích hoạt
                </span>
              )}
            </div>

            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-foreground leading-snug">
              {getTimeBasedGreeting()},{" "}
              <span className={`${readerPastel.titleAccent} font-bold`}>{user?.fullName || "Bạn"}</span>!
            </h2>

            <p className={`max-w-2xl text-xs sm:text-sm ${readerPastel.descColor} leading-relaxed`}>
              Chúc bạn có những giờ phút đọc sách thú vị. Bạn đang giữ{" "}
              <strong className="text-foreground font-semibold underline decoration-orange-400/50 underline-offset-2">
                {activeBorrows.length} cuốn sách
              </strong>{" "}
              đang mượn
              {overdueActiveBorrows.length > 0 ? (
                <>
                  {" "}và có{" "}
                  <strong className="text-destructive font-semibold">
                    {overdueActiveBorrows.length} cuốn quá hạn
                  </strong>{" "}
                  cần hoàn trả.
                </>
              ) : (
                " và không có cuốn sách nào bị quá hạn."
              )}
              {readerCirculationStatus && !readerCirculationStatus.eligibleToBorrow && (
                <span className="text-destructive font-medium block mt-1">
                  ⚠️ {readerCirculationStatus.blockReason}.
                </span>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0 pt-1 md:pt-0">
            <Button
              onClick={() => navigate("/books")}
              className={`gap-2 shadow-xs font-semibold ${readerPastel.primaryBtn} h-9 sm:h-10 px-4`}
            >
              <BookOpen className="h-4 w-4" />
              <span>Khám phá kho sách</span>
            </Button>
            <Button
              variant="outline"
              onClick={() => navigate("/borrow")}
              className={`gap-2 border hover:bg-muted font-medium ${readerPastel.outlineBtn} h-9 sm:h-10 px-4`}
            >
              <QrCode className="h-4 w-4" />
              <span>Phiếu mượn & Thẻ đọc</span>
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Reader Stats Grid */}
      <div className="grid gap-3 sm:gap-4 grid-cols-2 md:grid-cols-3">
        {[
          {
            label: "Sách đang mượn",
            value: activeBorrows.length.toString(),
            icon: BookOpen,
            accent: "var(--chart-1)",
            desc:
              overdueActiveBorrows.length > 0
                ? `Có ${overdueActiveBorrows.length} cuốn đã quá hạn cần mang trả`
                : "Tất cả sách đang mượn đều còn trong hạn"
          },
          {
            label: "Phiếu đặt trước",
            value: activeReservationsCount.toString(),
            icon: Clock,
            accent: "var(--chart-3)",
            desc: "Sách đang xếp hàng đợi bạn"
          },
          {
            label: "Vi phạm & Kỷ luật thẻ",
            value:
              readerCirculationStatus?.eligibleToBorrow === false
                ? readerCirculationStatus.primaryStatus === "SUSPENDED"
                  ? `Tạm ngưng ${readerCirculationStatus.suspensionRemainingDays || 0} ngày`
                  : readerCirculationStatus.primaryStatus === "PENDING_REMEDIATION"
                  ? `${readerCirculationStatus.pendingRemediationCount || 0} chờ khắc phục`
                  : `${overdueActiveBorrows.length} quá hạn`
                : "Đủ điều kiện",
            icon: AlertTriangle,
            accent: readerCirculationStatus?.eligibleToBorrow === false ? "var(--destructive)" : "var(--success)",
            desc:
              readerCirculationStatus?.eligibleToBorrow === false
                ? readerCirculationStatus.blockReason || "Quyền mượn tạm ngưng theo quy chế"
                : resolvedViolationsCount > 0
                  ? `Không còn vi phạm hiện hành (Đã xử lý ${resolvedViolationsCount} lượt trước đây)`
                  : "Không quá hạn, không tạm ngưng • Đủ điều kiện mượn sách"
          }
        ].map((s, idx) => (
          <Card key={idx} className="relative overflow-hidden">
            <div className="absolute inset-x-0 top-0 h-1" style={{ background: `linear-gradient(90deg, ${s.accent}, transparent)` }} />
            <CardContent className="p-5">
              <div className="flex items-center justify-between">
                <span className="text-xs uppercase tracking-wider text-muted-foreground">{s.label}</span>
                <div className="h-9 w-9 rounded-md grid place-items-center" style={{ background: `color-mix(in oklab, ${s.accent} 14%, transparent)`, color: s.accent }}>
                  <s.icon className="h-4 w-4" />
                </div>
              </div>
              <p className="mt-3 font-display text-3xl font-semibold tracking-tight">{s.value}</p>
              <p className="text-[11px] text-muted-foreground mt-2">{s.desc}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Borrowing Book List */}
      <div className="grid gap-6 md:grid-cols-3">
        <Card className="md:col-span-2">
          <CardHeader>
            <CardTitle className="font-display">Sách bạn đang mượn đọc</CardTitle>
            <p className="text-xs text-muted-foreground">Danh sách bản sao sách bạn đang giữ. Vui lòng hoàn trả đúng hạn về thư viện.</p>
          </CardHeader>
          <CardContent className="p-0">
            {activeBorrows.length === 0 ? (
              <div className="py-12 text-center text-muted-foreground text-sm flex flex-col items-center">
                <BookMarked className="h-8 w-8 text-muted mb-2 animate-bounce" />
                <p>Bạn không mượn cuốn sách nào gần đây.</p>
              </div>
            ) : (
              <div className="divide-y max-h-96 overflow-y-auto px-4 pb-4">
                {activeBorrows.map((b) => {
                  const isOverdue = isDateOverdue(b.due_date);
                  const diffDays = getDaysDiff(b.due_date);
                  const overdueDays = Math.max(1, Math.abs(diffDays));
                  const isDueToday = !isOverdue && diffDays === 0;
                  const isDueSoon = !isOverdue && diffDays >= 1 && diffDays <= 3;
                  const renewalCount = Number(b.renewal_count || 0);
                  const waitingRes = Number(b.waiting_reservations_count || 0);
                  const canQuickRenew = !isOverdue && renewalCount === 0 && waitingRes === 0;

                  return (
                    <div
                      key={b.id}
                      className={`py-3 px-2.5 my-1 rounded-xl border transition flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${isOverdue
                          ? "border-destructive/40 bg-destructive/[0.04]"
                          : isDueToday
                            ? "border-amber-500/45 bg-amber-500/[0.06]"
                            : isDueSoon
                              ? "border-sky-500/35 bg-sky-500/[0.04]"
                              : "border-transparent"
                        }`}
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium text-sm">{b.book_title}</p>
                          {b.qr_code && (
                            <code className="text-[10px] font-mono font-semibold text-primary/80 bg-primary/5 px-1.5 py-0.5 rounded border border-primary/15">
                              [{b.qr_code}]
                            </code>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          Hạn trả:{" "}
                          <span
                            className={
                              isOverdue
                                ? "text-destructive font-semibold"
                                : isDueToday
                                  ? "text-amber-600 dark:text-amber-400 font-semibold"
                                  : "font-semibold"
                            }
                          >
                            {new Date(b.due_date).toLocaleDateString("vi-VN")}
                          </span>
                          {isOverdue && (
                            <span className="ml-1.5 text-[11px] text-destructive font-medium">
                              • 🔴 Quá hạn {overdueDays} ngày (Đang tạm khóa mượn mới — Hãy trả sách để mở khóa)
                            </span>
                          )}
                          {isDueToday && (
                            <span className="ml-1.5 text-[11px] text-amber-700 dark:text-amber-300 font-medium">
                              • 🟠 Đúng ngày đến hạn — Trả tại Quầy hoặc thả qua Hòm 24/7
                            </span>
                          )}
                          {isDueSoon && (
                            <span className="ml-1.5 text-[11px] text-sky-700 dark:text-sky-300 font-medium">
                              • 🔔 Còn {diffDays} ngày đến hạn {canQuickRenew ? "(Chưa có người đặt trước — Có thể gia hạn nhanh)" : ""}
                            </span>
                          )}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {isOverdue ? (
                          <Badge
                            variant="destructive"
                            className="text-[10px] cursor-pointer"
                            onClick={() => navigate("/borrow")}
                          >
                            🔴 Quá hạn {overdueDays} ngày • Tạm khóa mượn mới
                          </Badge>
                        ) : isDueToday ? (
                          <>
                            <Badge
                              variant="outline"
                              onClick={() => navigate("/borrow")}
                              className="text-[10px] cursor-pointer bg-amber-500/15 text-amber-800 dark:text-amber-200 border-amber-500/40 font-semibold"
                            >
                              🟠 Đến hạn hôm nay • Trả tại Quầy / Hòm 24/7
                            </Badge>
                            {canQuickRenew && (
                              <Button
                                size="sm"
                                disabled={renewingId === b.id}
                                onClick={() => handleQuickRenewDashboard(b.id)}
                                className="h-6 px-2 text-[10px] gap-1 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                              >
                                <RefreshCw className={`h-3 w-3 ${renewingId === b.id ? "animate-spin" : ""}`} />
                                <span>Gia hạn nhanh 1-Chạm (+7 ngày)</span>
                              </Button>
                            )}
                          </>
                        ) : (
                          <>
                            {isDueSoon && canQuickRenew && (
                              <Button
                                size="sm"
                                disabled={renewingId === b.id}
                                onClick={() => handleQuickRenewDashboard(b.id)}
                                className="h-6 px-2.5 text-[10px] gap-1 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold shadow-xs cursor-pointer"
                              >
                                <RefreshCw className={`h-3 w-3 ${renewingId === b.id ? "animate-spin" : ""}`} />
                                <span>Gia hạn nhanh 1-Chạm (+7 ngày)</span>
                              </Button>
                            )}
                            <Badge
                              variant="outline"
                              className={`text-[10px] ${isDueSoon
                                  ? "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/30 font-semibold"
                                  : ""
                                }`}
                            >
                              {isDueSoon ? `🔔 Sắp đến hạn (Còn ${diffDays} ngày)` : `Đang mượn (Còn ${diffDays} ngày)`}
                            </Badge>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* AI Recommendations Shortcut */}
        <Card className="bg-gradient-to-br from-primary/5 to-success/5 border border-primary/20">
          <CardHeader>
            <CardTitle className="font-display flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary animate-pulse" /> Gợi ý AI của bạn
            </CardTitle>
            <p className="text-xs text-muted-foreground">Gợi ý các cuốn sách hấp dẫn dựa trên thói quen đọc của bạn</p>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-xs text-muted-foreground">
              Công nghệ gợi ý thông minh Content-based của Athenaeum đã phân tích hồ sơ mượn của bạn để lọc ra các tác phẩm phù hợp nhất.
            </p>
            <Button className="w-full gap-2 mt-2" onClick={() => navigate("/recommendations")}>
              Xem gợi ý cá nhân hóa
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
