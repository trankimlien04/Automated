import { useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, useLocation, Navigate } from "react-router-dom";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { TopBar } from "@/components/top-bar";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { ErrorBoundary } from "@/components/error-boundary";
import { ReaderOnboardingPreferencesModal } from "@/components/reader-onboarding-preferences-modal";
import { Button } from "@/components/ui/button";
import { CheckCircle2, Unlock, X } from "lucide-react";
import { installGlobalCameraGuard, forceStopAllCameraStreams } from "@/utils/cameraManager";

installGlobalCameraGuard();

// Nhập các trang giao diện (Pages)
import LoginPage from "./pages/login";
import Dashboard from "./pages/index";
import BooksPage from "./pages/books";
import ReadersPage from "./pages/readers";
import BorrowPage from "./pages/borrow";
import ReservationsPage from "./pages/reservations";
import FinesPage from "./pages/fines";
import NotificationsPage from "./pages/notifications";
import RecommendationsPage from "./pages/recommendations";
import ReportsPage from "./pages/reports";
import SettingsPage from "./pages/settings";
import AccountsPage from "./pages/accounts";
import CategoriesPage from "./pages/categories";
import AuthorsPage from "./pages/authors";
import PublishersPage from "./pages/publishers";
import ActivityLogsPage from "./pages/activity-logs";
import ProfilePage from "./pages/profile";
import BookRequestsPage from "./pages/book-requests";

const queryClient = new QueryClient();

const ROUTE_META: Record<string, { title: string; subtitle: string }> = {
  "/": { title: "Tổng quan", subtitle: "Bức tranh hoạt động thư viện hôm nay" },
  "/profile": { title: "Thông tin cá nhân & Thẻ định danh", subtitle: "Hồ sơ tài khoản, mã thẻ QR và bảo mật" },
  "/books": { title: "Danh mục Sách & Bản sao (QR)", subtitle: "Biên mục tài liệu, định danh mã QR và trạng thái lưu thông" },
  "/book-requests": { title: "Đề xuất & Phê duyệt Kho sách", subtitle: "Kiểm soát tài sản kho hai cấp Maker–Checker" },
  "/readers": { title: "Quản lý độc giả", subtitle: "Thẻ thư viện và hồ sơ cá nhân" },
  "/accounts": { title: "Quản lý tài khoản", subtitle: "Phân quyền và tài khoản mặc định hệ thống" },
  "/borrow": { title: "Mượn / Trả qua QR", subtitle: "Giao dịch lưu thông tự động qua mã thẻ & mã sách" },
  "/reservations": { title: "Đặt trước sách", subtitle: "Hàng đợi và thông báo tự động" },
  "/fines": { title: "Vi phạm & Kỷ luật mượn", subtitle: "Theo dõi trạng thái quyền mượn, quá hạn, tạm ngưng và khắc phục hư hỏng" },
  "/notifications": { title: "Trung tâm thông báo", subtitle: "Email & in-app realtime" },
  "/recommendations": { title: "Gợi ý sách AI", subtitle: "Content-based + Collaborative Filtering" },
  "/reports": { title: "Thống kê & Báo cáo", subtitle: "Phân tích hành vi đọc" },
  "/settings": { title: "Phê duyệt & Cài đặt", subtitle: "Quy chế vận hành, phê duyệt hai cấp Maker-Checker" },
  "/categories": { title: "Thể loại & Phân loại", subtitle: "Cấu trúc phân loại tài nguyên tri thức trong thư viện" },
  "/authors": { title: "Tác giả", subtitle: "Hồ sơ và tác phẩm của tác giả" },
  "/publishers": { title: "Nhà xuất bản", subtitle: "Thông tin các đơn vị xuất bản ấn phẩm" },
  "/activity-logs": { title: "Nhật ký hoạt động", subtitle: "Lịch sử thao tác và theo dõi vận hành hệ thống" },
};

function Layout({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const meta = ROUTE_META[location.pathname] ?? { title: "Athenaeum", subtitle: "" };
  const { user, accountNotice, dismissAccountNotice } = useAuth();
  const role = user?.role || "reader";

  useEffect(() => {
    document.documentElement.setAttribute("data-actor", role);
    document.body.setAttribute("data-actor", role);
    return () => {
      document.documentElement.removeAttribute("data-actor");
      document.body.removeAttribute("data-actor");
    };
  }, [role]);

  // Tự động tắt triệt để mọi camera phần cứng khi chuyển trang
  useEffect(() => {
    forceStopAllCameraStreams();
  }, [location.pathname]);

  return (
    <SidebarProvider>
      <div className="flex min-h-screen w-full relative overflow-x-hidden">
        {/* Ambient 2D Animated Aurora Mesh (Dynamic per Actor) */}
        <div className="fixed inset-0 pointer-events-none -z-10 overflow-hidden">
          <div
            className="absolute -top-32 -left-32 w-[34rem] h-[34rem] rounded-full blur-3xl animate-aurora opacity-45 dark:opacity-20 transition-colors duration-700"
            style={{ backgroundColor: "var(--aurora-1)" }}
          />
          <div
            className="absolute top-1/3 -right-32 w-[30rem] h-[30rem] rounded-full blur-3xl animate-aurora opacity-35 dark:opacity-15 transition-colors duration-700"
            style={{ backgroundColor: "var(--aurora-2)", animationDelay: "-6s" }}
          />
          <div
            className="absolute -bottom-32 left-1/4 w-[36rem] h-[36rem] rounded-full blur-3xl animate-aurora opacity-35 dark:opacity-15 transition-colors duration-700"
            style={{ backgroundColor: "var(--aurora-3)", animationDelay: "-12s" }}
          />
          <div
            className="absolute inset-0 opacity-[0.025] dark:opacity-[0.04]"
            style={{
              backgroundImage: "radial-gradient(circle, currentColor 1px, transparent 1px)",
              backgroundSize: "24px 24px",
            }}
          />
        </div>

        <div className="print:hidden">
          <AppSidebar />
        </div>
        <div className="flex flex-1 flex-col min-w-0">
          <div className="print:hidden">
            <TopBar title={meta.title} subtitle={meta.subtitle} />
          </div>
          <main className="flex-1 p-4 md:p-6 lg:p-8 space-y-5 print:p-0">
            {accountNotice && (
              <div
                className={`print:hidden rounded-xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm ${
                  accountNotice.kind === "change_password"
                    ? "border-amber-300 bg-amber-50/90 text-amber-950 dark:bg-amber-950/35 dark:border-amber-700 dark:text-amber-100"
                    : accountNotice.kind === "unlocked"
                    ? "border-sky-300 bg-sky-50/90 text-sky-950 dark:bg-sky-950/35 dark:border-sky-700 dark:text-sky-100"
                    : "border-emerald-300 bg-emerald-50/90 text-emerald-950 dark:bg-emerald-950/35 dark:border-emerald-700 dark:text-emerald-100"
                }`}
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div
                    className={`p-2 rounded-lg shrink-0 ${
                      accountNotice.kind === "change_password"
                        ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                        : accountNotice.kind === "unlocked"
                        ? "bg-sky-500/15 text-sky-600 dark:text-sky-400"
                        : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                    }`}
                  >
                    {accountNotice.kind === "unlocked" ? (
                      <Unlock className="h-5 w-5" />
                    ) : (
                      <CheckCircle2 className="h-5 w-5" />
                    )}
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-bold text-sm leading-snug">{accountNotice.title}</p>
                      {accountNotice.cardNumber && (
                        <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-white/80 dark:bg-slate-900/70 border border-current/20">
                          {accountNotice.cardNumber}
                        </span>
                      )}
                    </div>
                    <p className="text-xs leading-relaxed opacity-90">{accountNotice.message}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {accountNotice.kind === "change_password" && (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        window.location.href = "/profile";
                      }}
                      className="h-8 text-xs gap-1.5 bg-amber-600 hover:bg-amber-700 text-white"
                    >
                      Đổi mật khẩu ngay
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={dismissAccountNotice}
                    className="h-8 text-xs gap-1.5 bg-white/80 dark:bg-slate-900/70"
                  >
                    <X className="h-3.5 w-3.5" />
                    Đã hiểu
                  </Button>
                </div>
              </div>
            )}
            {children}
          </main>
        </div>
      </div>
      <ReaderOnboardingPreferencesModal />
      <Toaster richColors position="top-right" />
    </SidebarProvider>
  );
}

interface ProtectedRouteProps {
  children: React.ReactNode;
  allowedRoles?: string[];
}

// Component bảo vệ đường dẫn theo vai trò (Phân quyền RBAC)
function ProtectedRoute({ children, allowedRoles }: ProtectedRouteProps) {
  const { token, user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  if (!token) {
    return <Navigate to="/login" replace />;
  }

  if (allowedRoles && user && !allowedRoles.includes(user.role)) {
    // Nếu đã đăng nhập nhưng vai trò không được phép, chuyển về trang chủ
    return <Navigate to="/" replace />;
  }

  return <Layout>{children}</Layout>;
}

function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={150}>
          <ThemeProvider>
            <AuthProvider>
              <BrowserRouter>
              <Routes>
                {/* Public route */}
                <Route path="/login" element={<LoginPage />} />

                {/* Protected routes with Role-based protection */}
                <Route path="/" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
                <Route path="/profile" element={<ProtectedRoute><ProfilePage /></ProtectedRoute>} />
                <Route path="/books" element={<ProtectedRoute><BooksPage /></ProtectedRoute>} />
                <Route path="/borrow" element={<ProtectedRoute><BorrowPage /></ProtectedRoute>} />
                <Route path="/reservations" element={
                  <ProtectedRoute allowedRoles={["reader", "librarian"]}>
                    <ReservationsPage />
                  </ProtectedRoute>
                } />
                <Route path="/fines" element={<ProtectedRoute><FinesPage /></ProtectedRoute>} />
                <Route path="/notifications" element={<ProtectedRoute><NotificationsPage /></ProtectedRoute>} />
                <Route path="/recommendations" element={<ProtectedRoute><RecommendationsPage /></ProtectedRoute>} />
                
                {/* Readers Page - Only Librarians (Admin/Owner manage accounts via /accounts) */}
                <Route path="/readers" element={
                  <ProtectedRoute allowedRoles={["librarian"]}>
                    <ReadersPage />
                  </ProtectedRoute>
                } />

                <Route path="/categories" element={
                  <ProtectedRoute allowedRoles={["librarian"]}>
                    <CategoriesPage />
                  </ProtectedRoute>
                } />

                <Route path="/authors" element={
                  <ProtectedRoute allowedRoles={["librarian"]}>
                    <AuthorsPage />
                  </ProtectedRoute>
                } />

                <Route path="/publishers" element={
                  <ProtectedRoute allowedRoles={["librarian"]}>
                    <PublishersPage />
                  </ProtectedRoute>
                } />

                <Route path="/book-requests" element={
                  <ProtectedRoute allowedRoles={["librarian", "admin", "owner"]}>
                    <BookRequestsPage />
                  </ProtectedRoute>
                } />

                <Route path="/activity-logs" element={
                  <ProtectedRoute allowedRoles={["admin", "owner", "librarian"]}>
                    <ActivityLogsPage />
                  </ProtectedRoute>
                } />
                
                {/* Accounts Page - Admins and Owner */}
                <Route path="/accounts" element={
                  <ProtectedRoute allowedRoles={["admin", "owner"]}>
                    <AccountsPage />
                  </ProtectedRoute>
                } />
                
                {/* Reports Page - Librarians, Admins and Owner */}
                <Route path="/reports" element={
                  <ProtectedRoute allowedRoles={["admin", "librarian", "owner"]}>
                    <ReportsPage />
                  </ProtectedRoute>
                } />
                
                {/* Settings Page - Admins and Owner */}
                <Route path="/settings" element={
                  <ProtectedRoute allowedRoles={["admin", "owner"]}>
                    <SettingsPage />
                  </ProtectedRoute>
                } />
                
                <Route path="*" element={
                  <div className="flex min-h-screen items-center justify-center bg-background px-4">
                    <div className="max-w-md text-center">
                      <h1 className="text-7xl font-bold text-foreground">404</h1>
                      <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
                    </div>
                  </div>
                } />
              </Routes>
            </BrowserRouter>
            <Toaster richColors position="top-right" closeButton />
          </AuthProvider>
        </ThemeProvider>
      </TooltipProvider>
    </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
