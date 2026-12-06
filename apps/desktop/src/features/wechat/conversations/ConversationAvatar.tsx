import type { WechatContactAvatar } from "@pi-desktop/shared";
import { conversationInitial } from "./conversation-initial";
import { useContactAvatar } from "../customers/use-contact-avatar";
import { useVisibleOnce } from "../customers/use-visible-once";

/**
 * A conversation avatar: the locally cached head image when one exists, the
 * monogram otherwise.
 *
 * The view is the presentational seam, so the image and fallback branches are
 * renderable without the preload bridge. The container arms the head-image
 * read only when the row approaches the viewport, reusing the Customers
 * directory's queue and cache: a long session list or message page never
 * bursts the avatar database at mount.
 */
export function ConversationAvatarView({
  avatar,
  name,
  className,
  nodeRef,
}: {
  avatar?: WechatContactAvatar | null;
  name: string;
  className: string;
  nodeRef?: (node: HTMLSpanElement | null) => void;
}) {
  return (
    <span ref={nodeRef} className={className} aria-hidden>
      {avatar ? (
        <img className="wechat-avatar-image" src={avatar.dataUrl} alt="" />
      ) : (
        conversationInitial(name)
      )}
    </span>
  );
}

export function ConversationAvatar({
  username,
  name,
  className,
}: {
  /** Raw username (session id / sender identity); absent renders the monogram. */
  username?: string | null;
  name: string;
  className: string;
}) {
  const visible = useVisibleOnce();
  const key = username !== undefined && username !== null && username.trim().length > 0
    ? username.trim()
    : null;
  const avatar = useContactAvatar(visible.armed ? key : null);
  return (
    <ConversationAvatarView
      avatar={avatar}
      name={name}
      className={className}
      nodeRef={visible.ref}
    />
  );
}
