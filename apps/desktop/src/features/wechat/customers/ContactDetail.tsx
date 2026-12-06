import { useTranslation } from "react-i18next";
import type { WechatContactAvatar, WechatContactSummary } from "@pi-desktop/shared";
import { conversationInitial } from "../conversations/conversation-initial";
import { useContactAvatar } from "./use-contact-avatar";

const KIND_KEYS: Record<string, string> = {
  direct: "privateDomain.conversations.direct",
  group: "privateDomain.conversations.group",
  official: "privateDomain.conversations.official",
};

export function ContactAvatar({
  contact,
  size = "sm",
  avatar,
}: {
  contact: WechatContactSummary;
  size?: "sm" | "lg";
  avatar?: WechatContactAvatar | null;
}) {
  return (
    <span
      className={`contact-avatar contact-avatar-${size}`}
      aria-hidden={avatar ? undefined : true}
    >
      {avatar ? (
        <img className="contact-avatar-image" src={avatar.dataUrl} alt="" />
      ) : (
        conversationInitial(contact.displayName)
      )}
    </span>
  );
}

/**
 * The selected contact's read-only identity card. It renders only fields the
 * data service already exposes; there is no messaging, calling, tagging, or
 * remote avatar fetch, and Moments are not part of the current read path.
 */
function DetailField({ label, value }: { label: string; value: string }) {
  return (
    <div className="contact-detail-field">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

export function ContactDetail({ contact }: { contact: WechatContactSummary }) {
  const { t } = useTranslation();
  const avatar = useContactAvatar(contact.username);
  return (
    <section className="contact-detail" aria-label={contact.displayName}>
      <div className="contact-detail-head">
        <ContactAvatar contact={contact} size="lg" avatar={avatar} />
        <div className="contact-detail-identity">
          <h2>{contact.displayName}</h2>
          <p>{t(KIND_KEYS[contact.kind ?? "direct"])}</p>
        </div>
      </div>
      <dl className="contact-detail-fields">
        {contact.remark ? (
          <DetailField
            label={t("privateDomain.customers.detailRemark")}
            value={contact.remark}
          />
        ) : null}
        {contact.nickname ? (
          <DetailField
            label={t("privateDomain.customers.detailNickname")}
            value={contact.nickname}
          />
        ) : null}
        {contact.alias ? (
          <DetailField
            label={t("privateDomain.customers.detailAlias")}
            value={contact.alias}
          />
        ) : null}
        <DetailField
          label={t("privateDomain.customers.detailUsername")}
          value={contact.username}
        />
      </dl>
      <p className="contact-detail-readonly">
        {t("privateDomain.customers.readOnlyNote")}
      </p>
    </section>
  );
}
