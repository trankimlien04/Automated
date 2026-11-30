import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Inbox, FileCheck, ArrowRight
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { SmartBookDropModal } from "@/components/smart-book-drop-modal";
import { BookDropAuditModal } from "@/components/book-drop-audit-modal";

export function KioskToolsView() {
  const { user } = useAuth();
  const isLibrarian = user?.role === "librarian";
  const [smartBookDropOpen, setSmartBookDropOpen] = useState(false);
  const [bookDropAuditOpen, setBookDropAuditOpen] = useState(false);

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div>
        <h2 className="text-xl font-bold tracking-tight text-foreground">
          {isLibrarian ? "Quản Lý Trạm Hòm Trả Sách 24/7" : "Trạm Kiosk Hòm Trả Sách 24/7"}
        </h2>
        <p className="text-xs text-muted-foreground mt-0.5">
          {isLibrarian
            ? "Hỗ trợ trạm Kiosk để bạn đọc tự phục vụ thả sách ngoài giờ 24/7 và công cụ kiểm kê, đối soát nhập kho sách vật lý."
            : "Giao diện vận hành trạm Kiosk tự phục vụ đặt ngoài cửa thư viện cho độc giả quét trả sách ngoài giờ 24/7."}
        </p>
      </div>

      <div className={`grid grid-cols-1 ${isLibrarian ? "md:grid-cols-2" : "max-w-xl"} gap-5`}>
        {/* Card 1: Hòm trả sách 24/7 */}
        <Card className="border-border hover:border-primary/40 transition-all shadow-xs flex flex-col justify-between">
          <CardHeader className="pb-3">
            <div className="h-10 w-10 rounded-xl bg-sky-500/10 text-sky-600 flex items-center justify-center mb-2">
              <Inbox className="h-5 w-5" />
            </div>
            <CardTitle className="text-base font-bold">Hòm Trả Sách 24/7 (Kiosk Tự Phục Vụ)</CardTitle>
            <CardDescription className="text-xs leading-relaxed">
              Mô phỏng giao diện trạm Kiosk thả sách ngoài giờ dành cho bạn đọc trả sách nhanh khi thư viện đóng cửa kèm ảnh minh chứng.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            <Button
              onClick={() => setSmartBookDropOpen(true)}
              className="w-full h-9 text-xs font-semibold gap-1.5 cursor-pointer bg-sky-600 hover:bg-sky-700 text-white"
            >
              <span>Mở Kiosk Trả Sách</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </CardContent>
        </Card>

        {/* Card 2: Kiểm kê Hòm sách (Chỉ dành cho Thủ thư) */}
        {isLibrarian && (
          <Card className="border-border hover:border-primary/40 transition-all shadow-xs flex flex-col justify-between">
            <CardHeader className="pb-3">
              <div className="h-10 w-10 rounded-xl bg-purple-500/10 text-purple-600 flex items-center justify-center mb-2">
                <FileCheck className="h-5 w-5" />
              </div>
              <CardTitle className="text-base font-bold">Đối Soát & Kiểm Kê Hòm Sách</CardTitle>
              <CardDescription className="text-xs leading-relaxed">
                Mở danh sách các cuốn sách được bạn đọc thả vào hòm trong đêm, đối soát tình trạng sách thực tế và xác nhận nhập lại kho.
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-0">
              <Button
                onClick={() => setBookDropAuditOpen(true)}
                className="w-full h-9 text-xs font-semibold gap-1.5 cursor-pointer bg-purple-600 hover:bg-purple-700 text-white"
              >
                <span>Kiểm Kê Hòm Sách</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Modals */}
      <SmartBookDropModal
        open={smartBookDropOpen}
        onOpenChange={setSmartBookDropOpen}
      />

      {isLibrarian && (
        <BookDropAuditModal
          open={bookDropAuditOpen}
          onOpenChange={setBookDropAuditOpen}
        />
      )}
    </div>
  );
}
export default KioskToolsView;
