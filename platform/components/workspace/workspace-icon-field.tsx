"use client";

import { ImageSquareIcon } from "@phosphor-icons/react";
import { useRef, useTransition } from "react";

import { setWorkspaceIcon } from "@/app/(app)/actions";
import { Avatar } from "@/components/ui/avatar";
import { Button, Spinner } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";

const UPLOAD_SIDE = 512;

/** Center-crops and downscales in the browser, so the upload stays small; the server re-encodes it anyway. */
async function prepareIcon(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const size = Math.min(UPLOAD_SIDE, side);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas is not available.");
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.92));
  if (!blob) throw new Error("The image couldn't be encoded.");
  return blob;
}

export function WorkspaceIconField({ workspace }: { workspace: { id: string; slug: string; name: string; icon: string | null } }) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();

  function save(blob: Blob | null) {
    startTransition(async () => {
      const form = new FormData();
      form.set("workspaceId", workspace.id);
      if (blob) form.set("icon", new File([blob], "icon.webp", { type: blob.type }));
      const result = await setWorkspaceIcon(form);
      if (result.ok) toast.success(blob ? "Image updated" : "Image removed");
      else toast.error(result.error);
    });
  }

  return (
    <div className="flex items-center gap-3">
      <Avatar name={workspace.name} seed={workspace.slug} src={workspace.icon} size="xl" square />
      <div className="grid gap-1.5">
        <div className="flex gap-2">
          <Button type="button" variant="outline" disabled={pending} onClick={() => input.current?.click()}>
            {pending ? <Spinner /> : <ImageSquareIcon />}
            {workspace.icon ? "Change image" : "Upload image"}
          </Button>
          {workspace.icon ? (
            <Button type="button" variant="ghost-muted" disabled={pending} onClick={() => save(null)}>
              Remove
            </Button>
          ) : null}
        </div>
        <p className="text-faint text-xs">Square works best. PNG, JPEG, WebP, GIF or AVIF.</p>
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          prepareIcon(file).then(save, () => toast.error("This file isn't a readable image."));
        }}
      />
    </div>
  );
}
