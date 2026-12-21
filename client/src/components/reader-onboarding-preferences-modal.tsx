import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Sparkles,
  Tag,
  PenTool,
  Search,
  Check,
  Loader2,
  BookOpen,
} from "lucide-react";
import api from "@/services/api";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";

interface OptionItem {
  id: number;
  name: string;
}

const QUICK_TOPIC_SUGGESTIONS = [
  "Phát triển bản thân",
  "Tâm lý học",
  "Chữa lành",
  "Lập trình & AI",
  "Tài chính cá nhân",
  "Văn học kinh điển",
  "Kỹ năng giao tiếp",
];

const getDismissKey = (userId: number | string) =>
  `athenaeum_prefs_prompt_dismissed_${userId}`;

export function clearPreferencesPromptDismissal(userId?: number | string) {
  try {
    if (userId !== undefined) {
      localStorage.removeItem(getDismissKey(userId));
    } else {
      Object.keys(localStorage).forEach((k) => {
        if (k.startsWith("athenaeum_prefs_prompt_dismissed_")) {
          localStorage.removeItem(k);
        }
      });
    }
  } catch {
    // ignore
  }
}

export function ReaderOnboardingPreferencesModal() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const isReader = user?.role === "reader";

  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [allCategories, setAllCategories] = useState<OptionItem[]>([]);
  const [allAuthors, setAllAuthors] = useState<OptionItem[]>([]);
  const [selectedCategories, setSelectedCategories] = useState<number[]>([]);
  const [selectedAuthors, setSelectedAuthors] = useState<number[]>([]);
  const [preferredTopics, setPreferredTopics] = useState("");
  const [authorSearch, setAuthorSearch] = useState("");

  useEffect(() => {
    if (!isReader || !user?.id) {
      setOpen(false);
      return;
    }

    const dismissKey = getDismissKey(user.id);
    try {
      if (localStorage.getItem(dismissKey) === "1") {
        return;
      }
    } catch {
      // ignore
    }

    let cancelled = false;
    const checkPreferences = async () => {
      try {
        const res = await api.get("/recommendations/preferences");
        if (cancelled || !res.data) return;

        const prefs = res.data.preferences || {};
        const favCats: number[] = Array.isArray(prefs.favorite_categories)
          ? prefs.favorite_categories.map(Number)
          : [];
        const favAuthors: number[] = Array.isArray(prefs.favorite_authors)
          ? prefs.favorite_authors.map(Number)
          : [];
        const topics: string = String(prefs.preferred_topics || "").trim();

        const hasAnyPreference =
          favCats.length > 0 || favAuthors.length > 0 || topics.length > 0;

        if (!hasAnyPreference) {
          setAllCategories(res.data.all_categories || []);
          setAllAuthors(res.data.all_authors || []);
          setSelectedCategories([]);
          setSelectedAuthors([]);
          setPreferredTopics("");
          setOpen(true);
        }
      } catch {
        // Bỏ qua lỗi ngầm để không bao giờ chặn luồng đăng nhập
      }
    };

    const timer = window.setTimeout(checkPreferences, 450);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isReader, user?.id]);

  const filteredAuthors = useMemo(() => {
    const q = authorSearch.trim().toLowerCase();
    const list = q
      ? allAuthors.filter((a) => a.name.toLowerCase().includes(q))
      : allAuthors;
    return list.slice(0, 30);
  }, [allAuthors, authorSearch]);

  const toggleCategory = (id: number) => {
    setSelectedCategories((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleAuthor = (id: number) => {
    setSelectedAuthors((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const appendQuickTopic = (topic: string) => {
    const parts = preferredTopics
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.some((p) => p.toLowerCase() === topic.toLowerCase())) return;
    setPreferredTopics([...parts, topic].join(", "));
  };

  const handleDismissForLater = () => {
    if (user?.id) {
      try {
        localStorage.setItem(getDismissKey(user.id), "1");
      } catch {
        // ignore
      }
    }
    setOpen(false);
    toast.info("Đã bỏ qua! Bạn vẫn có thể tùy chỉnh sở thích bất cứ lúc nào trong mục Gợi ý AI.");
  };

  const handleSave = async (goToRecommendations: boolean) => {
    if (
      selectedCategories.length === 0 &&
      selectedAuthors.length === 0 &&
      !preferredTopics.trim()
    ) {
      toast.warning("Vui lòng chọn ít nhất 1 thể loại, tác giả hoặc chủ đề — hoặc bấm Bỏ qua.");
      return;
    }

    setSaving(true);
    try {
      const res = await api.post("/recommendations/preferences", {
        favorite_categories: selectedCategories,
        favorite_authors: selectedAuthors,
        preferred_topics: preferredTopics.trim(),
      });
      if (user?.id) {
        try {
          localStorage.setItem(getDismissKey(user.id), "1");
        } catch {
          // ignore
        }
      }
      window.dispatchEvent(new CustomEvent("athenaeum-preferences-updated"));
      toast.success(
        res.data?.message ||
          "Đã lưu sở thích đọc! Hệ thống Gợi ý AI đã cá nhân hóa theo gu của bạn."
      );
      setOpen(false);
      if (goToRecommendations) {
        navigate("/recommendations");
      }
    } catch (error: any) {
      toast.error(
        error.response?.data?.message || "Không thể lưu sở thích đọc, vui lòng thử lại."
      );
    } finally {
      setSaving(false);
    }
  };

  const totalSelected =
    selectedCategories.length +
    selectedAuthors.length +
    (preferredTopics.trim() ? 1 : 0);

  if (!isReader) return null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) handleDismissForLater();
      }}
    >
      <DialogContent className="sm:max-w-[660px] p-0 overflow-hidden border-[#E7D5BC] dark:border-amber-900/40 bg-[#FFFDF9] dark:bg-card">
        {/* Warm Pastel Header */}
        <div className="bg-gradient-to-r from-[#FDF6EC] via-[#FBF0E0] to-[#F5E4CC] dark:from-amber-950/50 dark:via-amber-950/35 dark:to-orange-950/30 px-6 py-5 border-b border-[#EBD8BE] dark:border-amber-900/40">
          <DialogHeader className="text-left space-y-1.5">
            <div className="flex items-center gap-2">
              <div className="h-9 w-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-800 dark:text-amber-300 shrink-0">
                <Sparkles className="h-5 w-5" />
              </div>
              <div>
                <DialogTitle className="text-lg font-bold text-[#3E2715] dark:text-amber-100">
                  Bạn có muốn tùy chỉnh sở thích đọc ngay không?
                </DialogTitle>
                <DialogDescription className="text-xs text-[#7A5638] dark:text-amber-200/80">
                  Chào {user?.full_name || "bạn đọc"}! Chọn vài thể loại, tác giả hoặc chủ đề quan tâm để AI gợi ý đúng sách hợp gu ngay từ lần đầu.
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
        </div>

        {/* Body */}
        <div className="px-6 py-4 space-y-4 max-h-[62vh] overflow-y-auto">
          {/* 1. Categories */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold uppercase tracking-wider text-[#6B4A2D] dark:text-amber-200 flex items-center gap-1.5">
                <Tag className="h-3.5 w-3.5" />
                1. Thể loại yêu thích
              </label>
              <Badge variant="outline" className="text-[11px] border-[#DFC7A7] text-[#7A5638] bg-[#FDF6EC]">
                Đã chọn {selectedCategories.length}
              </Badge>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {allCategories.map((cat) => {
                const active = selectedCategories.includes(cat.id);
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => toggleCategory(cat.id)}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium transition-all border cursor-pointer flex items-center gap-1.5 ${
                      active
                        ? "bg-[#8C4A1E] text-white border-[#8C4A1E] shadow-xs"
                        : "bg-white dark:bg-muted/40 text-[#4A321F] dark:text-foreground border-[#E4D1B8] dark:border-border hover:bg-[#FDF6EC] hover:border-[#CFA87A]"
                    }`}
                  >
                    {active && <Check className="h-3 w-3" />}
                    {cat.name}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Authors */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold uppercase tracking-wider text-[#6B4A2D] dark:text-amber-200 flex items-center gap-1.5">
                <PenTool className="h-3.5 w-3.5" />
                2. Tác giả yêu thích (tùy chọn)
              </label>
              <Badge variant="outline" className="text-[11px] border-[#DFC7A7] text-[#7A5638] bg-[#FDF6EC]">
                Đã chọn {selectedAuthors.length}
              </Badge>
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                value={authorSearch}
                onChange={(e) => setAuthorSearch(e.target.value)}
                placeholder="Tìm nhanh tên tác giả..."
                className="pl-8 h-8 text-xs bg-white dark:bg-background border-[#E4D1B8]"
              />
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto p-1">
              {filteredAuthors.map((author) => {
                const active = selectedAuthors.includes(author.id);
                return (
                  <button
                    key={author.id}
                    type="button"
                    onClick={() => toggleAuthor(author.id)}
                    className={`px-2.5 py-1 rounded-full text-xs transition-all border cursor-pointer flex items-center gap-1 ${
                      active
                        ? "bg-amber-700 text-white border-amber-700"
                        : "bg-white dark:bg-muted/40 text-foreground border-[#E4D1B8] dark:border-border hover:bg-[#FDF6EC]"
                    }`}
                  >
                    {active && <Check className="h-3 w-3" />}
                    {author.name}
                  </button>
                );
              })}
              {filteredAuthors.length === 0 && (
                <p className="text-xs text-muted-foreground italic py-1">
                  Không tìm thấy tác giả khớp từ khóa.
                </p>
              )}
            </div>
          </div>

          {/* 3. Topics */}
          <div className="space-y-2">
            <label className="text-xs font-semibold uppercase tracking-wider text-[#6B4A2D] dark:text-amber-200 flex items-center gap-1.5">
              <BookOpen className="h-3.5 w-3.5" />
              3. Chủ đề / Từ khóa quan tâm (tùy chọn)
            </label>
            <Input
              value={preferredTopics}
              onChange={(e) => setPreferredTopics(e.target.value)}
              placeholder="VD: lập trình, chữa lành, tài chính cá nhân, kỹ năng giao tiếp..."
              className="h-9 text-xs bg-white dark:bg-background border-[#E4D1B8]"
            />
            <div className="flex flex-wrap gap-1.5">
              {QUICK_TOPIC_SUGGESTIONS.map((topic) => (
                <button
                  key={topic}
                  type="button"
                  onClick={() => appendQuickTopic(topic)}
                  className="px-2 py-0.5 rounded-md text-[11px] bg-[#FDF6EC] hover:bg-[#F5E4CC] text-[#7A5638] border border-[#E7D5BC] transition-colors cursor-pointer"
                >
                  + {topic}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <DialogFooter className="px-6 py-3.5 bg-[#FAF4EB]/80 dark:bg-muted/20 border-t border-[#EBD8BE] dark:border-border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleDismissForLater}
            disabled={saving}
            className="text-xs text-[#7A5638] hover:text-[#3E2715] hover:bg-[#F3E5D0] cursor-pointer"
          >
            Bỏ qua
          </Button>
          <div className="flex items-center gap-2 justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => handleSave(false)}
              disabled={saving || totalSelected === 0}
              className="text-xs border-[#D9BC96] text-[#5C3A1E] hover:bg-[#FDF6EC] cursor-pointer"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
              Lưu sở thích
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => handleSave(true)}
              disabled={saving || totalSelected === 0}
              className="text-xs bg-[#8C4A1E] hover:bg-[#733B16] text-white cursor-pointer gap-1.5"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              Lưu &amp; Xem Gợi ý AI
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

