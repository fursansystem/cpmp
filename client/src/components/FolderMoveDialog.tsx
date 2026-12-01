import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Folder, ChevronRight, LayoutGrid } from "lucide-react";
import { type ProjectFolder, type Document } from "@shared/schema";
import { formatBilingualFolderName } from "@shared/document-metadata";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

interface FolderMoveDialogProps {
  items: (Document | ProjectFolder)[];
  isOpen: boolean;
  onClose: () => void;
  onMove: (targetFolderId: string | null) => Promise<void>;
  currentFolders: ProjectFolder[];
}

export function FolderMoveDialog({ items, isOpen, onClose, onMove, currentFolders }: FolderMoveDialogProps) {
  const { toast } = useToast();
  const { i18n } = useTranslation();
  const lang = (i18n.language || "ar").toLowerCase().startsWith("ar") ? "ar" : "en";
  const isAr = lang === "ar";
  const [targetFolderId, setTargetFolderId] = useState<string | null>(null);
  const [isMoving, setIsMoving] = useState(false);

  // Filter out the folders being moved and their children to prevent circular reference
  const isValidTarget = (folderId: string | null) => {
    if (items.length === 0) return false;
    
    for (const item of items) {
      if ("parentId" in item) { // It's a folder
        if (folderId === item.id) return false;
        // Check if folderId is a child of item.id (recursive)
        let currentId = folderId;
        while (currentId) {
          const parent = currentFolders.find(f => f.id === currentId);
          if (parent?.parentId === item.id) return false;
          currentId = parent?.parentId || null;
        }
      }
    }
    return true;
  };

  const handleMove = async () => {
    try {
      setIsMoving(true);
      await onMove(targetFolderId);
      onClose();
    } catch (error: any) {
      toast({ title: "Error", description: error.message, variant: "destructive" });
    } finally {
      setIsMoving(false);
    }
  };

  const FolderItem = ({ folder, level = 0 }: { folder: ProjectFolder, level?: number }) => {
    const isSelected = targetFolderId === folder.id;
    const canMoveHere = isValidTarget(folder.id);

    return (
      <div className="flex flex-col">
        <button
          onClick={() => canMoveHere && setTargetFolderId(folder.id)}
          disabled={!canMoveHere}
          className={cn(
            "flex items-center gap-2 px-3 py-2 text-sm transition-colors rounded-md text-start w-full",
            isSelected ? "bg-primary text-primary-foreground font-medium" : "hover:bg-muted text-muted-foreground",
            !canMoveHere && "opacity-50 cursor-not-allowed"
          )}
          style={{ paddingLeft: `${(level + 1) * 16}px` }}
        >
          <Folder className={cn("h-4 w-4 shrink-0", isSelected ? "text-primary-foreground" : "text-primary opacity-60")} />
          <span className="truncate">{formatBilingualFolderName(folder.name, lang)}</span>
        </button>
        {currentFolders
          .filter(f => f.parentId === folder.id)
          .map(child => <FolderItem key={child.id} folder={child} level={level + 1} />)}
      </div>
    );
  };

  if (items.length === 0) return null;

  const sortedRootFolders = [...currentFolders.filter(f => !f.parentId)].sort((a, b) => {
    const aNum = /^\d{2}\s*-/.test(a.name);
    const bNum = /^\d{2}\s*-/.test(b.name);
    if (aNum && bNum) return a.name.localeCompare(b.name, "en");
    if (aNum && !bNum) return -1;
    if (!aNum && bNum) return 1;
    return a.name.localeCompare(b.name);
  });

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-sm h-[500px] flex flex-col p-0 overflow-hidden shadow-2xl border-none">
        <DialogHeader className="p-5 border-b">
          <DialogTitle>{isAr ? "نقل إلى مجلد" : "Move to Folder"}</DialogTitle>
        </DialogHeader>
        
        <ScrollArea className="flex-1 p-4 shadow-inner bg-muted/5">
          <div className="space-y-1">
            <button
              onClick={() => isValidTarget(null) && setTargetFolderId(null)}
              disabled={!isValidTarget(null)}
              className={cn(
                "flex items-center gap-2 px-3 py-2 text-sm transition-colors rounded-md text-start w-full",
                targetFolderId === null ? "bg-primary text-primary-foreground font-medium" : "hover:bg-muted text-muted-foreground",
                !isValidTarget(null) && "opacity-50 cursor-not-allowed"
              )}
            >
              <LayoutGrid className={cn("h-4 w-4", targetFolderId === null ? "text-primary-foreground" : "text-primary opacity-60")} />
              <span>{isAr ? "الصفحة الرئيسية" : "Project Root"}</span>
            </button>
            {sortedRootFolders.map(folder => <FolderItem key={folder.id} folder={folder} />)}
          </div>
        </ScrollArea>

        <DialogFooter className="p-5 border-t flex items-center justify-end gap-3">
          <Button variant="ghost" onClick={onClose} size="sm">
            {isAr ? "إلغاء" : "Cancel"}
          </Button>
          <Button
            onClick={handleMove}
            disabled={isMoving}
            size="sm"
            className="px-6 rounded-lg font-bold"
          >
            {isMoving ? (isAr ? "جاري النقل..." : "Moving...") : (isAr ? "نقل إلى هنا" : "Move Here")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
