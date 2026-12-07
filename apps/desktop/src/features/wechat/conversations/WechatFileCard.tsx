import { useTranslation } from "react-i18next";
import type { WechatMessageFile } from "@pi-desktop/shared";
import { formatFileSize } from "./file-size";

/**
 * One file-transfer row as a card: an extension tile, the file name, and the
 * declared size. The view is the SSR seam; the name renders as a text node and
 * the tile is decorative, so nothing from the message is interpreted as markup.
 * A message without a declared extension shows the generic tile, and a size
 * that is absent or unusable omits the size line instead of claiming bytes.
 */
export function WechatFileCardView({
  file,
  locale,
}: {
  file: WechatMessageFile;
  locale?: string;
}) {
  const size = formatFileSize(file.sizeBytes, locale);
  const badge = file.extension ? file.extension.slice(0, 4).toUpperCase() : "FILE";
  return (
    <div className="wechat-file-card">
      <span className="wechat-file-icon" aria-hidden>
        {badge}
      </span>
      <span className="wechat-file-body">
        <span className="wechat-file-name">{file.name}</span>
        {size ? <span className="wechat-file-size">{size}</span> : null}
      </span>
    </div>
  );
}

export function WechatFileCard({ file }: { file: WechatMessageFile }) {
  const { i18n } = useTranslation();
  return (
    <WechatFileCardView
      file={file}
      locale={i18n.resolvedLanguage ?? i18n.language}
    />
  );
}
