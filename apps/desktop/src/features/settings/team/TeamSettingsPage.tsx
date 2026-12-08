/**
 * Settings -> Team & permissions.
 *
 * The operator directory for the shared workstation: who works here, with
 * which role, and whether they are disabled. Main remains authoritative —
 * every management action here is one sender-asserted IPC call, and the
 * unlocked-admin window is re-checked there on entry. When the five-minute
 * admin window is lapsed this page disables every management control and
 * asks for the current administrator's PIN first; a signed-in operator sees
 * the reason instead of a PIN field they could never fill.
 *
 * The idle-lock row is read-only in Phase A: Main enforces the 10/5 minute
 * defaults as constants, and the editable policy lands with Phase B. The PIN
 * recovery boundary is product copy, not a control: a forgotten admin PIN can
 * only be reset with OS-level access to this machine.
 *
 * `TeamSettingsView` is the SSR seam; `TeamSettingsPage` binds it to the
 * operator store. PINs live in the dialogs' local state for one request and
 * are never stored, logged, or echoed.
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  WechatOperatorRole,
  WechatOperatorSession,
  WechatOperatorSummary,
} from "@pi-desktop/shared";
import {
  Badge,
  Button,
  Field,
  Input,
  OverlayBackdrop,
  portalOverlay,
  SegmentedControl,
} from "../../../components/ui";
import { SettingsMenuSelect } from "../../../components/settings/SettingsMenuSelect";
import { ModalLayer } from "../../../lib/portal-visibility";
import { useModalDialog } from "../../../lib/use-modal-dialog";
import {
  operatorErrorCopyKey,
  operatorInitials,
  pinReady,
  useWechatOperator,
} from "../../operators/use-wechat-operator";
import { SettingsCard, SettingsRow } from "../primitives";

export { pinReady };

export type TeamSettingsCreateInput = {
  name: string;
  role: WechatOperatorRole;
  /** Administrators always carry one; operators may omit it. */
  pin?: string;
};

export type TeamSettingsUpdateInput = {
  id: string;
  role?: WechatOperatorRole;
  disabled?: boolean;
  /** Consumed only when the update promotes a PIN-less operator to admin. */
  pin?: string;
};

/** Adding an administrator needs a PIN: without one admin actions never unlock. */
export function addOperatorReady(input: {
  name: string;
  role: WechatOperatorRole;
  pin: string;
}): boolean {
  if (input.name.trim() === "") return false;
  if (input.role === "admin") return pinReady(input.pin);
  return input.pin === "" || pinReady(input.pin);
}

/** Granting the admin role to a PIN-less operator must carry a new PIN. */
export function promotionNeedsPin(
  target: Pick<WechatOperatorSummary, "role" | "hasPin">,
  nextRole: WechatOperatorRole,
): boolean {
  return nextRole === "admin" && target.role !== "admin" && !target.hasPin;
}

function TeamError({ error }: { error: string | null }) {
  const { t } = useTranslation();
  const key = operatorErrorCopyKey(error);
  if (key === null) return null;
  return (
    <p className="team-settings-error" role="alert">
      {t(key)}
    </p>
  );
}

function AdminUnlockCard({
  busy,
  error,
  onAdminUnlock,
}: {
  busy: boolean;
  error: string | null;
  onAdminUnlock: (pin: string) => void;
}) {
  const { t } = useTranslation();
  const [pin, setPin] = useState("");
  return (
    <SettingsCard
      title={t("settings.teamUnlockTitle")}
      caption={t("settings.teamUnlockBody")}
    >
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
      <TeamError error={error} />
    </SettingsCard>
  );
}

export function AddOperatorDialog({
  busy,
  error,
  onCancel,
  onCreate,
}: {
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onCreate: (input: TeamSettingsCreateInput) => void;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalDialog(dialogRef, { onClose: onCancel });
  const [name, setName] = useState("");
  const [role, setRole] = useState<WechatOperatorRole>("operator");
  const [pin, setPin] = useState("");
  const ready = addOperatorReady({ name, role, pin });

  return portalOverlay(
    <ModalLayer>
      <OverlayBackdrop
        className="overlay"
        role="presentation"
        onClick={(event) => {
          if (event.target === event.currentTarget) onCancel();
        }}
      >
        <div
          ref={dialogRef}
          className="dialog team-settings-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={t("settings.teamAdd")}
        >
          <form
            className="operator-gate-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!ready || busy) return;
              onCreate({
                name: name.trim(),
                role,
                ...(pin === "" ? {} : { pin }),
              });
            }}
          >
            <Field label={t("operators.nameLabel")}>
              <Input
                value={name}
                autoComplete="off"
                aria-label={t("operators.nameLabel")}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field label={t("settings.teamRole")}>
              <SegmentedControl
                value={role}
                onChange={setRole}
                options={[
                  { value: "operator", label: t("settings.teamRoleOperator") },
                  { value: "admin", label: t("settings.teamRoleAdmin") },
                ]}
                label={t("settings.teamRole")}
              />
            </Field>
            <Field
              label={t("settings.teamPin")}
              hint={
                role === "admin" ? t("operators.pinRequired") : t("operators.pinOptional")
              }
            >
              <Input
                type="password"
                value={pin}
                autoComplete="new-password"
                aria-label={t("operators.pinLabel")}
                onChange={(event) => setPin(event.target.value)}
              />
            </Field>
            <TeamError error={error} />
            <div className="operator-gate-actions">
              <Button type="button" onClick={onCancel} disabled={busy}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={!ready || busy}>
                {t("settings.teamAdd")}
              </Button>
            </div>
          </form>
        </div>
      </OverlayBackdrop>
    </ModalLayer>,
  );
}

/** The promotion prompt: the granted admin role needs its first PIN. */
export function PromoteAdminDialog({
  target,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  target: WechatOperatorSummary;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (pin: string) => void;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalDialog(dialogRef, { onClose: onCancel });
  const [pin, setPin] = useState("");
  const ready = pinReady(pin);

  return portalOverlay(
    <ModalLayer>
      <OverlayBackdrop
        className="overlay"
        role="presentation"
        onClick={(event) => {
          if (event.target === event.currentTarget) onCancel();
        }}
      >
        <div
          ref={dialogRef}
          className="dialog team-settings-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={t("settings.teamPromoteTitle", { name: target.name })}
        >
          <form
            className="operator-gate-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!ready || busy) return;
              onSubmit(pin);
            }}
          >
            <h2 className="operator-gate-title">
              {t("settings.teamPromoteTitle", { name: target.name })}
            </h2>
            <Field label={t("operators.pinLabel")} hint={t("operators.pinRequired")}>
              <Input
                type="password"
                value={pin}
                autoComplete="new-password"
                aria-label={t("operators.pinLabel")}
                onChange={(event) => setPin(event.target.value)}
              />
            </Field>
            <TeamError error={error} />
            <div className="operator-gate-actions">
              <Button type="button" onClick={onCancel} disabled={busy}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" variant="primary" disabled={!ready || busy}>
                {t("settings.teamPromoteConfirm")}
              </Button>
            </div>
          </form>
        </div>
      </OverlayBackdrop>
    </ModalLayer>,
  );
}

export type TeamSettingsViewProps = {
  session: WechatOperatorSession | null;
  operators: WechatOperatorSummary[];
  busy: boolean;
  error: string | null;
  onAdminUnlock: (pin: string) => void;
  onCreate: (input: TeamSettingsCreateInput) => void;
  onUpdate: (input: TeamSettingsUpdateInput) => void;
};

/** The directory's pure view: one session snapshot plus the intents. */
export function TeamSettingsView({
  session,
  operators,
  busy,
  error,
  onAdminUnlock,
  onCreate,
  onUpdate,
}: TeamSettingsViewProps) {
  const { t } = useTranslation();
  const [addOpen, setAddOpen] = useState(false);
  const [promoting, setPromoting] = useState<WechatOperatorSummary | null>(null);

  const isAdmin = session?.role === "admin";
  const unlocked = isAdmin && session?.adminUnlocked === true;

  const requestRole = (target: WechatOperatorSummary, role: WechatOperatorRole) => {
    if (!unlocked || busy || role === target.role) return;
    if (promotionNeedsPin(target, role)) {
      setPromoting(target);
      return;
    }
    onUpdate({ id: target.id, role });
  };

  const confirmPromotion = (pin: string) => {
    const target = promoting;
    if (target === null) return;
    setPromoting(null);
    onUpdate({ id: target.id, role: "admin", pin });
  };

  return (
    <div className="settings-stack team-settings">
      {!unlocked ? (
        isAdmin ? (
          <AdminUnlockCard busy={busy} error={error} onAdminUnlock={onAdminUnlock} />
        ) : (
          <p className="team-settings-notice">{t("operators.errorForbidden")}</p>
        )
      ) : (
        <TeamError error={error} />
      )}

      <SettingsCard
        title={t("settings.teamOperators")}
        action={
          <Button
            variant="secondary"
            size="sm"
            disabled={!unlocked || busy}
            onClick={() => setAddOpen(true)}
          >
            {t("settings.teamAdd")}
          </Button>
        }
      >
        {operators.map((operator) => (
          <SettingsRow
            key={operator.id}
            title={operator.name}
            detail={
              <span className="team-settings-row-meta">
                <Badge tone={operator.role === "admin" ? "success" : "neutral"}>
                  {operator.role === "admin"
                    ? t("settings.teamRoleAdmin")
                    : t("settings.teamRoleOperator")}
                </Badge>
                {operator.disabled ? (
                  <Badge tone="warning">{t("settings.teamDisabled")}</Badge>
                ) : null}
                {session?.operatorId === operator.id ? (
                  <Badge tone="neutral">{t("operators.onShift")}</Badge>
                ) : null}
              </span>
            }
          >
            <div className="team-settings-actions">
              <SettingsMenuSelect
                value={operator.role}
                label={t("settings.teamRole")}
                disabled={!unlocked || busy}
                busy={busy}
                options={[
                  { id: "operator", label: t("settings.teamRoleOperator") },
                  { id: "admin", label: t("settings.teamRoleAdmin") },
                ]}
                onChange={(next) =>
                  requestRole(operator, next === "admin" ? "admin" : "operator")
                }
              />
              <Button
                variant="secondary"
                size="sm"
                disabled={!unlocked || busy}
                onClick={() =>
                  onUpdate({ id: operator.id, disabled: !operator.disabled })
                }
              >
                {operator.disabled
                  ? t("settings.teamEnable")
                  : t("settings.teamDisable")}
              </Button>
            </div>
          </SettingsRow>
        ))}
      </SettingsCard>

      <SettingsCard title={t("settings.teamIdleLock")}>
        <SettingsRow title={t("settings.teamIdleLock")}>
          <span className="team-settings-readonly">{t("settings.teamIdleLockValue")}</span>
        </SettingsRow>
        <SettingsRow title={t("settings.teamPin")}>
          <span className="team-settings-readonly">{t("settings.teamPinRecovery")}</span>
        </SettingsRow>
      </SettingsCard>

      {addOpen ? (
        <AddOperatorDialog
          busy={busy}
          error={error}
          onCancel={() => setAddOpen(false)}
          onCreate={(input) => {
            setAddOpen(false);
            onCreate(input);
          }}
        />
      ) : null}

      {promoting !== null ? (
        <PromoteAdminDialog
          target={promoting}
          busy={busy}
          error={error}
          onCancel={() => setPromoting(null)}
          onSubmit={confirmPromotion}
        />
      ) : null}
    </div>
  );
}

/** The app's binding: roster, admin window, and directory writes from the store. */
export function TeamSettingsPage() {
  const session = useWechatOperator((state) => state.session);
  const operators = useWechatOperator((state) => state.operators);
  const busy = useWechatOperator((state) => state.busy);
  const error = useWechatOperator((state) => state.error);
  const refresh = useWechatOperator((state) => state.refresh);
  const create = useWechatOperator((state) => state.create);
  const update = useWechatOperator((state) => state.update);
  const adminUnlock = useWechatOperator((state) => state.adminUnlock);

  // The admin window is Main-side truth and lapses on its own clock: re-read
  // it when the destination opens instead of trusting the last snapshot.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <TeamSettingsView
      session={session}
      operators={operators}
      busy={busy}
      error={error}
      onAdminUnlock={(pin) => void adminUnlock(pin)}
      onCreate={(input) => void create(input)}
      onUpdate={(input) => void update(input)}
    />
  );
}
