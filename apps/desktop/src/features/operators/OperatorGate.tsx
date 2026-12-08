/**
 * The workstation gate: operator setup, shift selection, and the idle lock.
 *
 * The gate renders from the Main-authoritative operator store and never
 * decides anything itself — the directory, the session, and the deadlines all
 * come from `useWechatOperator`. It sits over the shell (AppShell renders it
 * next to the overlay host) so startup work and the surfaces below keep
 * running, and it has no closing path: no close control, no backdrop
 * dismissal, no Escape handler, because leaving the gate unauthenticated
 * would hand the shared workstation to the next person at the keyboard.
 *
 * `OperatorGateView` is the SSR seam; the container below wires it to the
 * store. PINs live only in this form's local state for the length of one
 * request: nothing here logs, stores, or echoes them.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WechatOperatorSummary } from "@pi-desktop/shared";
import {
  Badge,
  Button,
  Field,
  Input,
  OverlayBackdrop,
  portalOverlay,
} from "../../components/ui";
import { ModalLayer } from "../../lib/portal-visibility";
import { useModalDialog } from "../../lib/use-modal-dialog";
import {
  firstAdminReady,
  operatorErrorCopyKey,
  operatorInitials,
  pinReady,
  useWechatOperator,
  type WechatOperatorLockReason,
  type WechatOperatorStatus,
} from "./use-wechat-operator";

export type OperatorGateViewStatus = "loading" | "setup" | "select" | "locked";

/**
 * Which gate surface one store state presents. The store's "locked" is the
 * umbrella gate-up state: an idle expiry shows the locked explanation, while
 * a boot selection or a rail switch shows the plain shift prompt. "active"
 * never renders the gate; it maps to the selection for completeness.
 */
export function gateViewStatus(
  status: WechatOperatorStatus,
  lockReason: WechatOperatorLockReason | null,
): OperatorGateViewStatus {
  if (status === "loading" || status === "setup") return status;
  return status === "locked" && lockReason === "idle" ? "locked" : "select";
}

export type OperatorGateViewProps = {
  status: OperatorGateViewStatus;
  operators: WechatOperatorSummary[];
  /** The operator this workstation used last; preselected when still valid. */
  lastOperatorId: string | null;
  /** Stable error code from the last failed action; never a PIN. */
  error: string | null;
  busy: boolean;
  onRetry: () => void;
  onCreate: (name: string, pin: string) => void;
  onVerify: (operatorId: string, pin?: string) => void;
};

function useOperatorErrorMessage(error: string | null): string | null {
  const { t } = useTranslation();
  const key = operatorErrorCopyKey(error);
  return key === null ? null : t(key);
}

function GateError({ error }: { error: string | null }) {
  const message = useOperatorErrorMessage(error);
  if (message === null) return null;
  return (
    <p className="operator-gate-error" role="alert">
      {message}
    </p>
  );
}

function SetupForm({
  error,
  busy,
  onCreate,
}: {
  error: string | null;
  busy: boolean;
  onCreate: (name: string, pin: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const ready = firstAdminReady({ name, pin, confirmPin });

  return (
    <form
      className="operator-gate-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready || busy) return;
        onCreate(name.trim(), pin);
      }}
    >
      <Field label={t("operators.nameLabel")}>
        <Input
          value={name}
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field label={t("operators.pinLabel")} hint={t("operators.pinRequired")}>
        <Input
          type="password"
          value={pin}
          autoComplete="new-password"
          aria-label={t("operators.pinLabel")}
          onChange={(event) => setPin(event.target.value)}
        />
      </Field>
      <Field label={t("operators.pinConfirm")}>
        <Input
          type="password"
          value={confirmPin}
          autoComplete="new-password"
          aria-label={t("operators.pinConfirm")}
          onChange={(event) => setConfirmPin(event.target.value)}
        />
      </Field>
      <GateError error={error} />
      <div className="operator-gate-actions">
        <Button type="submit" variant="primary" disabled={!ready || busy}>
          {t("operators.verify")}
        </Button>
      </div>
    </form>
  );
}

function SelectionForm({
  status,
  operators,
  lastOperatorId,
  error,
  busy,
  onVerify,
}: {
  status: "select" | "locked";
  operators: WechatOperatorSummary[];
  lastOperatorId: string | null;
  error: string | null;
  busy: boolean;
  onVerify: (operatorId: string, pin?: string) => void;
}) {
  const { t } = useTranslation();
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const remembered = operators.find(
      (operator) => operator.id === lastOperatorId && !operator.disabled,
    );
    return (
      remembered?.id ??
      operators.find((operator) => !operator.disabled)?.id ??
      null
    );
  });
  const [pin, setPin] = useState("");

  // A directory refresh can retire the selected row; fall back to the first
  // operator the shift may actually start with.
  useEffect(() => {
    if (
      selectedId !== null &&
      operators.some((operator) => operator.id === selectedId && !operator.disabled)
    ) {
      return;
    }
    setSelectedId(operators.find((operator) => !operator.disabled)?.id ?? null);
    setPin("");
  }, [operators, selectedId]);

  const selected = operators.find((operator) => operator.id === selectedId) ?? null;
  const ready =
    selected !== null &&
    !selected.disabled &&
    (!selected.hasPin || pinReady(pin));

  return (
    <form
      className="operator-gate-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (selected === null || !ready || busy) return;
        onVerify(selected.id, selected.hasPin ? pin : undefined);
      }}
    >
      <div
        className="operator-gate-choices"
        role="group"
        aria-label={t("operators.selectOperator")}
      >
        {operators.map((operator) => {
          const active = operator.id === selectedId;
          return (
            <Button
              key={operator.id}
              type="button"
              variant="ghost"
              className={active ? "operator-gate-choice is-selected" : "operator-gate-choice"}
              aria-pressed={active}
              disabled={operator.disabled || busy}
              onClick={() => {
                if (operator.id === selectedId) return;
                setPin("");
                setSelectedId(operator.id);
              }}
            >
              <span className="operator-gate-initials" aria-hidden>
                {operatorInitials(operator.name)}
              </span>
              <span className="operator-gate-choice-copy">
                <span className="operator-gate-choice-name">{operator.name}</span>
                <span className="operator-gate-choice-meta">
                  {operator.role === "admin" ? (
                    <Badge>{t("operators.admin")}</Badge>
                  ) : null}
                  {operator.disabled ? (
                    <Badge tone="warning">{t("settings.teamDisabled")}</Badge>
                  ) : null}
                  {active && !operator.disabled && operator.id === lastOperatorId ? (
                    <Badge tone="success">{t("operators.onShift")}</Badge>
                  ) : null}
                </span>
              </span>
            </Button>
          );
        })}
      </div>
      {selected !== null && selected.hasPin ? (
        <Field label={t("operators.pinLabel")}>
          <Input
            type="password"
            value={pin}
            autoComplete="current-password"
            aria-label={t("operators.pinLabel")}
            onChange={(event) => setPin(event.target.value)}
          />
        </Field>
      ) : null}
      <GateError error={error} />
      <div className="operator-gate-actions">
        <Button type="submit" variant="primary" disabled={!ready || busy}>
          {status === "locked" ? t("operators.switchOperator") : t("operators.verify")}
        </Button>
      </div>
    </form>
  );
}

/**
 * The gate's pure view: one status plus the directory and the intents.
 * Exported for the SSR tests; the container below is the app's binding.
 */
export function OperatorGateView(props: OperatorGateViewProps) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  // Focus moves in, Tab stays inside, and Escape is deliberately unanswered.
  useModalDialog(dialogRef);

  const title =
    props.status === "setup"
      ? t("operators.setupTitle")
      : props.status === "locked"
        ? t("operators.lockedTitle")
        : t("operators.gateTitle");

  let body: ReactNode;
  if (props.status === "loading") {
    body = (
      <div className="operator-gate-loading" role="status">
        <span className="route-pending-indicator" aria-hidden />
        <span>{t("common.loading")}</span>
        {props.error !== null ? (
          <Button variant="secondary" size="sm" onClick={props.onRetry}>
            {t("errors.action.retry")}
          </Button>
        ) : null}
      </div>
    );
  } else if (props.status === "setup") {
    body = (
      <SetupForm error={props.error} busy={props.busy} onCreate={props.onCreate} />
    );
  } else {
    body = (
      <SelectionForm
        status={props.status}
        operators={props.operators}
        lastOperatorId={props.lastOperatorId}
        error={props.error}
        busy={props.busy}
        onVerify={props.onVerify}
      />
    );
  }

  const copy =
    props.status === "setup"
      ? t("operators.setupBody")
      : props.status === "locked"
        ? t("operators.lockedBody")
        : t("operators.gateBody");

  return portalOverlay(
    <ModalLayer>
      <OverlayBackdrop
        className="overlay operator-gate-overlay"
        role="presentation"
      >
        <div
          ref={dialogRef}
          className="dialog operator-gate"
          role="dialog"
          aria-modal="true"
          aria-label={title}
        >
          <div className="operator-gate-content">
            <p className="operator-gate-kicker">{t("app.shellName")}</p>
            <div className="operator-gate-head">
              <h2 className="operator-gate-title">{title}</h2>
              <p className="operator-gate-body">{copy}</p>
            </div>
            {body}
          </div>
        </div>
      </OverlayBackdrop>
    </ModalLayer>,
  );
}

/**
 * The app's gate: renders from the Main-authoritative store and sends the
 * intents back through it. The first administrator is one create followed by
 * one verify, so the shift starts on the account that was just created.
 */
export function OperatorGate() {
  const status = useWechatOperator((state) => state.status);
  const operators = useWechatOperator((state) => state.operators);
  const lockReason = useWechatOperator((state) => state.lockReason);
  const error = useWechatOperator((state) => state.error);
  const busy = useWechatOperator((state) => state.busy);
  const lastOperatorId = useWechatOperator((state) => state.lastOperatorId);
  const refresh = useWechatOperator((state) => state.refresh);
  const create = useWechatOperator((state) => state.create);
  const verify = useWechatOperator((state) => state.verify);

  // The store's "locked" is the umbrella gate-up state: an idle expiry shows
  // the locked explanation, while a boot selection or a rail switch shows the
  // plain shift prompt. "active" never renders this container.
  const viewStatus = gateViewStatus(status, lockReason);

  return (
    <OperatorGateView
      status={viewStatus}
      operators={operators}
      lastOperatorId={lastOperatorId}
      error={error}
      busy={busy}
      onRetry={() => void refresh()}
      onCreate={(name, pin) => {
        void (async () => {
          const created = await create({ name, role: "admin", pin });
          if (created) await verify(created.id, pin);
        })();
      }}
      onVerify={(operatorId, pin) => void verify(operatorId, pin)}
    />
  );
}
