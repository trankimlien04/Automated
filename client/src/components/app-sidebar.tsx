import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  LayoutDashboard,
  BookOpen,
  Users,
  QrCode,
  CalendarClock,
  Bell,
  Sparkles,
  BarChart3,
  Settings,
  BookMarked,
  LogOut,
  ShieldCheck,
  Tag,
  PenTool,
  Building2,
  Activity,
  User,
  Zap,
  ArrowRightLeft,
  FileSpreadsheet,
  Inbox,
  ClipboardCheck,
  ChevronDown,
  ChevronRight,
  FolderTree,
} from "lucide-react";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";

const roleMap: Record<string, string> = {
  admin: "Quản trị viên IT",
  librarian: "Thủ thư",
  reader: "Độc giả",
  owner: "Chủ thư viện / Giám đốc",
};

interface SubMenuItem {
  title: string;
  url: string;
  icon: any;
}

interface MenuItem {
  title: string;
  url: string;
  icon: any;
  children?: SubMenuItem[];
}

interface MenuGroup {
  label: string;
  items: MenuItem[];
}

export function AppSidebar() {
  const location = useLocation();
  const pathname = location.pathname;
  const { user, logout } = useAuth();
  const [openSubMenus, setOpenSubMenus] = useState<Record<string, boolean>>({
    "Danh mục phụ trợ": true,
  });

  const currentPath = location.pathname + location.search;
  const isActive = (url: string) => {
    if (url === "/") return pathname === "/" && !location.search;
    if (url.includes("?")) {
      return currentPath === url;
    }
    if (url === "/borrow") {
      return pathname === "/borrow" && !location.search;
    }
    return pathname === url || pathname.startsWith(url + "/");
  };

  const toggleSubMenu = (title: string, defaultOpen: boolean) => {
    setOpenSubMenus((prev) => ({
      ...prev,
      [title]: prev[title] !== undefined ? !prev[title] : !defaultOpen,
    }));
  };

  const role = user?.role || "reader";
  const isReader = role === "reader";
  const isLibrarian = role === "librarian";
  const isAdmin = role === "admin";
  const isOwner = role === "owner";

  // Phân bổ danh mục điều hướng tối ưu hóa tuyệt đối theo 4 Actor (RBAC):
  let menuGroups: MenuGroup[] = [];

  if (isReader) {
    // 1. ĐỘC GIẢ (READER) - 2 nhóm tinh gọn, không gian tự phục vụ
    menuGroups = [
      {
        label: "KHÁM PHÁ & MƯỢN SÁCH",
        items: [
          { title: "Tổng quan", url: "/", icon: LayoutDashboard },
          { title: "Tra cứu sách", url: "/books", icon: BookOpen },
          { title: "Mượn & Trả sách", url: "/borrow", icon: QrCode },
          { title: "Đặt trước sách", url: "/reservations", icon: CalendarClock },
          { title: "Gợi ý AI", url: "/recommendations", icon: Sparkles },
        ],
      },
      {
        label: "TÀI KHOẢN & LỊCH SỬ",
        items: [
          { title: "Hồ sơ & Thẻ đọc", url: "/profile", icon: User },
          { title: "Lịch sử & Kỷ luật", url: "/fines", icon: ShieldCheck },
          { title: "Thông báo", url: "/notifications", icon: Bell },
        ],
      },
    ];
  } else if (isLibrarian) {
    // 2. THỦ THƯ (LIBRARIAN) - 3 nhóm nghiệp vụ lưu thông, kho và bạn đọc
    menuGroups = [
      {
        label: "NGHIỆP VỤ LƯU THÔNG",
        items: [
          { title: "Tổng quan", url: "/", icon: LayoutDashboard },
          { title: "Quầy lưu thông", url: "/borrow", icon: Zap },
          { title: "Sổ mượn trả", url: "/borrow?mode=history", icon: FileSpreadsheet },
          { title: "Hàng đợi đặt trước", url: "/reservations", icon: CalendarClock },
          { title: "Hòm Trả Sách 24/7", url: "/borrow?mode=dropbox", icon: Inbox },
          { title: "Xử lý vi phạm", url: "/fines", icon: ShieldCheck },
        ],
      },
      {
        label: "QUẢN LÝ KHO SÁCH",
        items: [
          { title: "Kho sách & Bản sao", url: "/books", icon: BookOpen },
          { title: "Phiếu đề xuất kho", url: "/book-requests", icon: ClipboardCheck },
          {
            title: "Danh mục phụ trợ",
            url: "/categories",
            icon: FolderTree,
            children: [
              { title: "Thể loại", url: "/categories", icon: Tag },
              { title: "Tác giả", url: "/authors", icon: PenTool },
              { title: "Nhà xuất bản", url: "/publishers", icon: Building2 },
            ],
          },
          { title: "Nhật ký kho sách", url: "/activity-logs", icon: Activity },
        ],
      },
      {
        label: "BẠN ĐỌC & BÁO CÁO",
        items: [
          { title: "Quản lý độc giả", url: "/readers", icon: Users },
          { title: "Báo cáo & Thống kê", url: "/reports", icon: BarChart3 },
          { title: "Thông báo", url: "/notifications", icon: Bell },
        ],
      },
    ];
  } else if (isAdmin) {
    // 3. QUẢN TRỊ VIÊN IT (ADMIN) - 3 nhóm quản trị hệ thống, dữ liệu và vận hành
    menuGroups = [
      {
        label: "QUẢN TRỊ HỆ THỐNG",
        items: [
          { title: "Tổng quan", url: "/", icon: LayoutDashboard },
          { title: "Tài khoản & Phân quyền", url: "/accounts", icon: ShieldCheck },
          { title: "Cấu hình quy chế", url: "/settings", icon: Settings },
          { title: "Nhật ký kiểm toán", url: "/activity-logs", icon: Activity },
        ],
      },
      {
        label: "GIÁM SÁT DỮ LIỆU",
        items: [
          { title: "Giám sát kho sách", url: "/books", icon: BookOpen },
          { title: "Theo dõi đề xuất kho", url: "/book-requests", icon: ClipboardCheck },
        ],
      },
      {
        label: "BÁO CÁO & VẬN HÀNH",
        items: [
          { title: "Sổ lưu thông", url: "/borrow?mode=history", icon: FileSpreadsheet },
          { title: "Kiosk Hòm trả 24/7", url: "/borrow?mode=kiosk", icon: Inbox },
          { title: "Báo cáo & Thống kê", url: "/reports", icon: BarChart3 },
          { title: "Thông báo", url: "/notifications", icon: Bell },
        ],
      },
    ];
  } else if (isOwner) {
    // 4. CHỦ THƯ VIỆN / GIÁM ĐỐC (OWNER) - 2 nhóm điều hành và phê duyệt cấp cao
    menuGroups = [
      {
        label: "ĐIỀU HÀNH & BÁO CÁO",
        items: [
          { title: "Tổng quan", url: "/", icon: LayoutDashboard },
          { title: "Báo cáo & Thống kê", url: "/reports", icon: BarChart3 },
          { title: "Thông báo", url: "/notifications", icon: Bell },
        ],
      },
      {
        label: "PHÊ DUYỆT & GIÁM SÁT",
        items: [
          { title: "Duyệt quy chế (Checker)", url: "/settings", icon: Settings },
          { title: "Duyệt đề xuất kho (Checker)", url: "/book-requests", icon: ClipboardCheck },
          { title: "Giám sát kho sách", url: "/books", icon: BookOpen },
          { title: "Sổ lưu thông toàn viện", url: "/borrow?mode=history", icon: FileSpreadsheet },
          { title: "Tài khoản & Phân quyền", url: "/accounts", icon: ShieldCheck },
          { title: "Nhật ký hoạt động", url: "/activity-logs", icon: Activity },
          { title: "Vi phạm & Kỷ luật", url: "/fines", icon: ShieldCheck },
        ],
      },
    ];
  }

  const renderItems = (items: MenuItem[]) => (
    <SidebarMenu>
      {items.map((item) => {
        // Render item with sub-menu (accordion/nested children)
        if (item.children && item.children.length > 0) {
          const isParentActive = item.children.some((c) => isActive(c.url));
          const isExpanded = openSubMenus[item.title] ?? isParentActive;

          return (
            <SidebarMenuItem key={item.title}>
              <SidebarMenuButton
                onClick={() => toggleSubMenu(item.title, isParentActive)}
                isActive={isParentActive}
                tooltip={item.title}
                className="flex items-center justify-between cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <item.icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="leading-snug whitespace-normal group-data-[collapsible=icon]:hidden font-medium">
                    {item.title}
                  </span>
                </div>
                <div className="group-data-[collapsible=icon]:hidden">
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
                  )}
                </div>
              </SidebarMenuButton>

              {isExpanded && (
                <SidebarMenuSub>
                  {item.children.map((child) => (
                    <SidebarMenuSubItem key={child.url}>
                      <SidebarMenuSubButton asChild isActive={isActive(child.url)}>
                        <Link to={child.url} className="flex items-center gap-2">
                          <child.icon className="h-3.5 w-3.5 shrink-0" />
                          <span>{child.title}</span>
                        </Link>
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  ))}
                </SidebarMenuSub>
              )}
            </SidebarMenuItem>
          );
        }

        // Standard single menu item
        return (
          <SidebarMenuItem key={item.url}>
            <SidebarMenuButton asChild isActive={isActive(item.url)} tooltip={item.title}>
              <Link to={item.url} title={item.title} className="flex items-center gap-3">
                <item.icon className="h-4 w-4 shrink-0" />
                <span className="leading-snug whitespace-normal group-data-[collapsible=icon]:hidden">{item.title}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <Link to="/" className="flex items-center gap-3 px-2 py-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-sm">
            <BookMarked className="h-5 w-5" />
          </div>
          <div className="flex flex-col leading-tight group-data-[collapsible=icon]:hidden">
            <span className="font-display text-lg font-semibold text-foreground">Athenaeum</span>
            <span className="text-[11px] uppercase tracking-widest text-muted-foreground">Thư viện thông minh</span>
          </div>
        </Link>
      </SidebarHeader>

      <SidebarContent>
        {menuGroups.map((group, idx) => (
          <SidebarGroup key={group.label || idx}>
            <SidebarGroupLabel className="text-[11px] font-bold tracking-wider text-muted-foreground/80 uppercase">
              {group.label}
            </SidebarGroupLabel>
            <SidebarGroupContent>{renderItems(group.items)}</SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarFooter>
        <div className="m-2 rounded-lg border border-border bg-card p-3 group-data-[collapsible=icon]:hidden">
          <Link to="/profile" className="flex items-center gap-2 mb-2 hover:bg-muted/50 p-1 rounded-md transition-colors group">
            <div className="h-8 w-8 rounded-full bg-gradient-to-br from-primary to-success text-primary-foreground grid place-items-center text-xs font-semibold shadow-sm">
              {user?.fullName?.split(" ").slice(-1)[0][0] || "U"}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium truncate group-hover:text-primary transition-colors">{user?.fullName || "Người dùng"}</p>
              <p className="text-xs text-muted-foreground truncate">{roleMap[user?.role || ""] || "Độc giả"}</p>
            </div>
          </Link>
          <Button 
            variant="ghost" 
            size="sm" 
            className="w-full justify-start text-destructive hover:bg-destructive/10 h-8 gap-2 px-2"
            onClick={logout}
          >
            <LogOut className="h-4 w-4" />
            <span>Đăng xuất</span>
          </Button>
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}
