import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import { X, Plus, Tag, Lock, Link2, ExternalLink, FolderInput } from "lucide-react";
import { type Document } from "@shared/schema";
import {
  DOCUMENT_TYPES,
  DOCUMENT_TYPE_INFO,
  formatBilingualFolderPath,
  getDocumentMetadata,
  getDocumentModuleLabel,
  getDocumentTypeLabel,
  isDocumentLocked,
  type DocumentTypeKey,
} from "@shared/document-metadata";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

interface DocumentMetadataDialogProps {
  document: Document | null;
  isOpen: boolean;
  onClose: () => void;
}

export function DocumentMetadataDialog({ document, isOpen, onClose }: DocumentMetadataDialogProps) {
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const { i18n } = useTranslation();
  const lang = (i18n.language || "ar").toLowerCase().startsWith("ar") ? "ar" : "en";
  const isAr = lang === "ar";

  const [name, setName] = useState("");
  const [category, setCategory] = useState("general");
  const [docType, setDocType] = useState<DocumentTypeKey>("general");
  const [autoMoveFolder, setAutoMoveFolder] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const [newTag, setNewTag] = useState("");

  const { data: suggestionTags = [] } = useQuery<string[]>({
    queryKey: [`/api/projects/${document?.projectId}/tags`],
    enabled: !!document?.projectId,
  });

  const meta = getDocumentMetadata((document as any)?.metadata);
  const usages = meta.usages ?? [];
  const locked = document ? isDocumentLocked(document) : false;

  useEffect(() => {
    if (document) {
      setName(document.name);
      setCategory(document.category);
      setTags(document.tags || []);
      const docMeta = getDocumentMetadata((document as any).metadata);
      setDocType(docMeta.origin?.docType || docMeta.usages?.[0]?.docType || "general");
      setAutoMoveFolder(false);
    }
  }, [document]);

  const updateMutation = useMutation({
    mutationFn: async (data: {
      name: string;
      category: string;
      tags: string[];
      docType: DocumentTypeKey;
      autoMoveFolder: boolean;
    }) => {
      const res = await apiRequest("PATCH", `/api/documents/${document?.id}`, data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/projects/${document?.projectId}/storage`] });
      queryClient.invalidateQueries({ queryKey: [`/api/projects/${document?.projectId}/tags`] });
      toast({
        title: isAr ? "تم التحديث" : "Updated",
        description: autoMoveFolder
          ? isAr
            ? "تم تحديث بيانات المستند ونقله إلى المجلد القياسي بنجاح"
            : "Document metadata updated and moved to its standard folder"
          : isAr
            ? "تم تحديث بيانات المستند (Metadata) بنجاح"
            : "Document metadata updated successfully",
      });
      onClose();
    },
    onError: (error: Error) => {
      toast({ title: isAr ? "خطأ" : "Error", description: error.message, variant: "destructive" });
    },
  });

  const handleAddTag = () => {
    const trimmed = newTag.trim();
    if (trimmed && !tags.includes(trimmed)) {
      setTags([...tags, trimmed]);
      setNewTag("");
    }
  };

  const handleRemoveTag = (tag: string) => {
    setTags(tags.filter((t) => t !== tag));
  };

  const selectedTypeInfo = DOCUMENT_TYPE_INFO[docType];

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[540px] max-h-[88vh] flex flex-col p-0 overflow-hidden">
        <DialogHeader className="px-6 pt-6 pb-3 border-b shrink-0">
          <DialogTitle className="flex items-center gap-2 text-base font-bold">
            <span>{isAr ? "بيانات وتصنيف المستند (Metadata)" : "Document Metadata & Classification"}</span>
            {locked && (
              <Badge variant="destructive" className="gap-1 text-[10px]">
                <Lock className="w-3 h-3" />
                {isAr ? "مؤرشف ومقفل" : "Locked Archive"}
              </Badge>
            )}
          </DialogTitle>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {locked && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
              <Lock className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {isAr
                  ? "هذا المستند مقفل للحماية الأرشيفية لأنه مرتبط بعقد مغلق/مسوّى أو سجل مالي/فحص معتمد، ولا يمكن حذفه."
                  : "This document is locked for archival integrity because it is linked to a closed contract or approved financial/inspection record."}
              </span>
            </div>
          )}

          <div className="grid gap-2">
            <Label htmlFor="name">{isAr ? "اسم المستند" : "Document Name"}</Label>
            <Input
              id="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label htmlFor="docType">{isAr ? "نوع المستند (التصنيف الموحّد)" : "Document Type"}</Label>
              <Select
                value={docType}
                onValueChange={(val) => {
                  const nextType = val as DocumentTypeKey;
                  setDocType(nextType);
                  const info = DOCUMENT_TYPE_INFO[nextType];
                  if (info && info.category) {
                    setCategory(info.category);
                  }
                }}
              >
                <SelectTrigger id="docType">
                  <SelectValue placeholder={isAr ? "اختر نوع المستند" : "Select document type"} />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {DOCUMENT_TYPES.map((typeKey) => (
                    <SelectItem key={typeKey} value={typeKey}>
                      {getDocumentTypeLabel(typeKey, lang)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="category">{isAr ? "الفئة (Category)" : "Category"}</Label>
              <Select value={category} onValueChange={setCategory}>
                <SelectTrigger id="category">
                  <SelectValue placeholder={isAr ? "اختر الفئة" : "Select category"} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="general">{isAr ? "عام (General)" : "General"}</SelectItem>
                  <SelectItem value="contract">{isAr ? "عقد (Contract)" : "Contract"}</SelectItem>
                  <SelectItem value="plan">{isAr ? "مخطط (Plan)" : "Plan"}</SelectItem>
                  <SelectItem value="invoice">{isAr ? "فاتورة (Invoice)" : "Invoice"}</SelectItem>
                  <SelectItem value="photo">{isAr ? "صورة (Photo)" : "Photo"}</SelectItem>
                  <SelectItem value="Delivery Note">{isAr ? "إذن استلام (Delivery Note)" : "Delivery Note"}</SelectItem>
                  <SelectItem value="snag list">{isAr ? "قائمة ملاحظات (Snag List)" : "Snag List"}</SelectItem>
                  <SelectItem value="other">{isAr ? "أخرى (Other)" : "Other"}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {selectedTypeInfo && selectedTypeInfo.folderPath.length > 0 && (
            <div className="rounded-xl border bg-muted/30 p-3 space-y-2">
              <div className="flex items-start gap-2.5">
                <Checkbox
                  id="auto-move-folder"
                  checked={autoMoveFolder}
                  onCheckedChange={(checked) => setAutoMoveFolder(Boolean(checked))}
                  className="mt-0.5"
                />
                <div className="space-y-1">
                  <Label htmlFor="auto-move-folder" className="text-xs font-bold cursor-pointer flex items-center gap-1.5">
                    <FolderInput className="w-3.5 h-3.5 text-primary" />
                    {isAr ? "نقل الملف تلقائياً إلى المجلد القياسي عند الحفظ" : "Auto-move to standard folder on save"}
                  </Label>
                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    {isAr ? "المسار: " : "Path: "}
                    <span className="font-semibold text-foreground">
                      {formatBilingualFolderPath(selectedTypeInfo.folderPath, lang)}
                    </span>
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="grid gap-2">
            <Label>{isAr ? "الوسوم (Tags)" : "Tags"}</Label>
            <div className="flex flex-wrap gap-1.5 mb-1">
              {tags.map((tag) => (
                <Badge key={tag} variant="secondary" className="gap-1 px-2 py-1 text-xs">
                  {tag}
                  <X
                    className="h-3 w-3 cursor-pointer hover:text-destructive"
                    onClick={() => handleRemoveTag(tag)}
                  />
                </Badge>
              ))}
            </div>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Input
                  placeholder={isAr ? "أضف وسماً للبحث السريع..." : "Add a tag for quick search..."}
                  value={newTag}
                  onChange={(e) => setNewTag(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handleAddTag())}
                />
                {newTag &&
                  suggestionTags.filter(
                    (t) => t.toLowerCase().includes(newTag.toLowerCase()) && !tags.includes(t),
                  ).length > 0 && (
                    <div className="absolute z-10 w-full mt-1 bg-background border rounded-md shadow-lg max-h-32 overflow-y-auto">
                      {suggestionTags
                        .filter((t) => t.toLowerCase().includes(newTag.toLowerCase()) && !tags.includes(t))
                        .map((t) => (
                          <div
                            key={t}
                            className="px-3 py-2 text-sm hover:bg-accent cursor-pointer flex items-center gap-2"
                            onClick={() => {
                              setTags([...tags, t]);
                              setNewTag("");
                            }}
                          >
                            <Tag className="h-3 w-3" />
                            {t}
                          </div>
                        ))}
                    </div>
                  )}
              </div>
              <Button type="button" size="icon" onClick={handleAddTag} variant="outline">
                <Plus className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <Separator />

          {/* Origin & Linked Usages across Modules */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="space-y-0.5">
                <Label className="text-xs font-bold flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5 text-primary" />
                  {isAr
                    ? `أماكن استخدام هذا الملف في النظام (${usages.length})`
                    : `Where This File Is Used (${usages.length})`}
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  {isAr
                    ? "كل الطلبات أو العقود أو السجلات التي أُرفق بها هذا الملف (نسخة واحدة بدون تكرار)"
                    : "All requests, contracts, or records referencing this single file (no duplicates)"}
                </p>
              </div>
              {meta.origin?.module && (
                <Badge variant="outline" className="text-[10px] shrink-0">
                  {isAr ? "المصدر: " : "Source: "}
                  {getDocumentModuleLabel(meta.origin.module, lang)}
                </Badge>
              )}
            </div>

            {usages.length === 0 ? (
              <div className="text-xs text-muted-foreground rounded-xl border border-dashed p-3 text-center">
                {isAr
                  ? "ملف مستقل غير مرتبط بسجل محدد حالياً (يمكن ربطه من أي قسم دون تكرار الملف)."
                  : "Standalone file not currently linked to a specific record (can be linked from any module without duplication)."}
              </div>
            ) : (
              <div className="space-y-2">
                {usages.map((u, idx) => (
                  <div
                    key={`${u.entityType}-${u.entityId}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-xl border bg-muted/20 p-2.5 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Badge variant="secondary" className="text-[10px] py-0 h-5">
                          {getDocumentTypeLabel(u.docType, lang)}
                        </Badge>
                        {u.entityRef && (
                          <span className="font-bold text-foreground truncate">{u.entityRef}</span>
                        )}
                        {u.locked && (
                          <Lock className="w-3 h-3 text-amber-600 shrink-0" />
                        )}
                      </div>
                      {u.partyName && (
                        <div className="text-[11px] text-muted-foreground truncate">
                          {isAr ? "الجهة / المقاول / المورد: " : "Party / Contractor / Supplier: "}
                          <span className="font-medium text-foreground">{u.partyName}</span>
                        </div>
                      )}
                    </div>
                    {u.linkUrl && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2.5 text-[11px] shrink-0 gap-1 text-primary"
                        onClick={() => {
                          onClose();
                          navigate(u.linkUrl!);
                        }}
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        {isAr ? "فتح السجل" : "Open Record"}
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="px-6 py-4 border-t shrink-0">
          <Button variant="ghost" onClick={onClose}>
            {isAr ? "إلغاء" : "Cancel"}
          </Button>
          <Button
            onClick={() => updateMutation.mutate({ name, category, tags, docType, autoMoveFolder })}
            disabled={updateMutation.isPending}
          >
            {updateMutation.isPending
              ? isAr
                ? "جاري الحفظ..."
                : "Saving..."
              : isAr
                ? "حفظ التغييرات"
                : "Save Changes"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
