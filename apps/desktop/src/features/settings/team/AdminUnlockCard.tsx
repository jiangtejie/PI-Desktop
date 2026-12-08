import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Field, Input } from "../../../components/ui";
import { SettingsCard } from "../primitives";
import {
  operatorErrorCopyKey,
  pinReady,
} from "../../operators/use-wechat-operator";

/**
 * The shared "administrator actions are locked" card.
 *
 * Both the Team settings page and the WeChat settings page sit behind the
 * unlocked-admin window; they share this card so the unlock interaction and
 * its error copy stay one implementation. The PIN is only sent upward, never
 * stored, and the submit stays disabled until the same `pinReady` rule Main
 * enforces is satisfied.
 */
export function AdminUnlockCard({
  title,
  caption,
  busy,
  error,
  onAdminUnlock,
}: {
  title: string;
  caption: string;
  busy: boolean;
  error: string | null;
  onAdminUnlock: (pin: string) => void;
}) {
  const { t } = useTranslation();
  const [pin, setPin] = useState("");
  return (
    <SettingsCard title={title} caption={caption}>
      <form
        className="team-settings-unlock"
        onSubmit={(event) => {
          event.preventDefault();
          if (!pinReady(pin) || busy) return;
          onAdminUnlock(pin);
          setPin("");
        }}
      >
        <Field label={t("operators.pinLabel")}>
          <Input
            type="password"
            value={pin}
            autoComplete="current-password"
            aria-label={t("operators.pinLabel")}
            onChange={(event) => setPin(event.target.value)}
          />
        </Field>
        <Button type="submit" variant="primary" disabled={!pinReady(pin) || busy}>
          {t("settings.teamUnlock")}
        </Button>
      </form>
      {(() => {
        const key = operatorErrorCopyKey(error);
        return key === null ? null : (
          <p className="team-settings-error" role="alert">
            {t(key)}
          </p>
        );
      })()}
    </SettingsCard>
  );
}
