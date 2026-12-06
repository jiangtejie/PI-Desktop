import type { WechatContactAvatar } from "@pi-desktop/shared";
import { conversationInitial } from "./conversation-initial";
import { useContactAvatar } from "../use-contact-avatar";
import { useVisibleOnce } from "../use-visible-once";

/** Presentational seam: the image branch renders without the preload bridge. */
export function ConversationAvatarView({
  avatar,
  title,
  className,
  nodeRef,
}: {
  avatar?: WechatContactAvatar | null;
  title: string;
  className: string;
  nodeRef?: (node: HTMLSpanElement | null) => void;
}) {
  return (
    <span className={className} ref={nodeRef} aria-hidden>
      {avatar ? (
        <img
          className="conversation-avatar-image"
          src={avatar.dataUrl}
          alt=""
          draggable={false}
        />
      ) : (
        conversationInitial(title)
      )}
    </span>
  );
}

/**
 * One conversation avatar: the account's locally cached `head_image` for the
 * session's username, falling back to the title monogram. The list arms rows
 * near the viewport (`lazy`); the reading pane's head reads immediately. Both
 * share the avatar unit's renderer cache and four-slot queue, so a row already
 * read for the list serves the head from memory.
 */
export function ConversationAvatar({
  username,
  title,
  className,
  lazy = false,
}: {
  username: string;
  title: string;
  className: string;
  lazy?: boolean;
}) {
  const visible = useVisibleOnce(lazy);
  const avatar = useContactAvatar(lazy && !visible.armed ? null : username);
  return (
    <ConversationAvatarView
      avatar={avatar}
      title={title}
      className={className}
      nodeRef={visible.ref}
    />
  );
}
