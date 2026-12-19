import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, RefreshCw, Send, X } from "lucide-react";
import Button from "../../components/ui/Button";
import IconButton from "../../components/ui/IconButton";
import { openExternal } from "../../components/ApiKeysGuideLink";
import { pushToast } from "../../components/Toaster";
import { useIsMobile } from "../../hooks/useIsMobile";
import { call } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { errorMessage, type PeticionesProfile, type TelegramLink } from "./types";
import { announcePeticionesAccountChange } from "./usePeticionesAccount";
import { usePeticionesProfiles } from "./usePeticionesProfiles";
import AccountTag from "../accounts/AccountTag";
import { onOpenTelegramLink, postpone, postponedFor, shouldPrompt } from "./telegramPrompt";

/** How often the open dialog checks whether Telegram got linked. */
const POLL_MS = 2500;

/** Mounted once in the main screen. Opens by itself after signing in without
 *  Telegram, and whenever something asks for it (openTelegramLink). */
export default function TelegramLinkPrompt({ language, accounts }: { language: AppLanguage; accounts: number[] }) {
  const profiles = usePeticionesProfiles(accounts);
  /** FTP account whose Telegram is being linked. */
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => onOpenTelegramLink(setOpen), []);
  // One at a time: closing it looks for the next one.
  useEffect(() => {
    if (open != null) return;
    const next = accounts.find((id) => shouldPrompt(profiles.get(id) ?? null, postponedFor(id)));
    if (next != null) setOpen(next);
  }, [accounts, profiles, open]);

  const close = useCallback(() => {
    const profile = open != null ? profiles.get(open) : undefined;
    if (open != null && profile) postpone(open, profile.username);
    setOpen(null);
  }, [open, profiles]);

  if (open == null || !accounts.includes(open)) return null;
  return (
    <TelegramLinkDialog key={open} language={language} accountId={open} showFtp={accounts.length > 1} onClose={close} />
  );
}

function TelegramLinkDialog({
  language,
  accountId,
  showFtp,
  onClose,
}: {
  language: AppLanguage;
  accountId: number;
  showFtp: boolean;
  onClose: () => void;
}) {
  const es = language === "es";
  const isMobile = useIsMobile();
  const [link, setLink] = useState<TelegramLink | null>(null);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [pending, setPending] = useState(false);

  const newCode = useCallback(async () => {
    setError("");
    setLink(null);
    setExpired(false);
    try {
      setLink(await call<TelegramLink>("link_peticiones_telegram", { accountId }));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [accountId]);

  // Each code cancels the one before, so only ask once: StrictMode mounts
  // twice, and the first answer could arrive last.
  useEffect(() => {
    const timer = window.setTimeout(() => void newCode(), 0);
    return () => window.clearTimeout(timer);
  }, [newCode]);

  useEffect(() => {
    if (!link) return;
    const timer = window.setTimeout(() => setExpired(true), link.expires_in * 1000);
    return () => window.clearTimeout(timer);
  }, [link]);

  // Linking happens in Telegram: notice it here without a button.
  useEffect(() => {
    let alive = true;
    let checking = false;
    const timer = window.setInterval(() => {
      if (checking) return;
      checking = true;
      call<PeticionesProfile>("get_peticiones_profile", { accountId })
        .then((me) => {
          if (!alive) return;
          if (me.pending_approval) {
            setPending(true);
          } else if (me.telegram_linked) {
            alive = false;
            pushToast({ kind: "success", title: es ? "Telegram vinculado" : "Telegram linked", subject: me.username });
            announcePeticionesAccountChange();
            onClose();
          }
        })
        .catch(() => undefined)
        .finally(() => {
          checking = false;
        });
    }, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [es, accountId, onClose]);

  // The reminders change too while the account waits for the OK.
  useEffect(() => {
    if (pending) announcePeticionesAccountChange();
  }, [pending]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* no clipboard here: the text can be selected */
    }
  };

  const heading = es ? "Vincula tu Telegram" : "Link your Telegram";

  return createPortal(
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.7)",
        backdropFilter: "blur(4px)",
        zIndex: 1000,
        display: "flex",
        alignItems: isMobile ? "flex-end" : "center",
        justifyContent: "center",
        padding: isMobile ? 0 : 16,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={heading}
        style={{
          background: "var(--color-surface)",
          border: "1px solid var(--color-border)",
          borderRadius: isMobile ? "var(--radius-lg) var(--radius-lg) 0 0" : "var(--radius-lg)",
          width: "100%",
          maxWidth: isMobile ? "100%" : 440,
          maxHeight: "88vh",
          overflowY: "auto",
        }}
      >
        <div
          style={{
            padding: "14px 16px",
            borderBottom: "1px solid var(--color-border)",
            display: "flex",
            alignItems: "center",
            gap: 10,
          }}
        >
          <Send size={17} aria-hidden="true" style={{ color: "var(--color-primary)" }} />
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 650, color: "var(--color-text)", flex: 1 }}>{heading}</h2>
          {showFtp && <AccountTag accountId={accountId} />}
          <IconButton size="sm" variant="ghost" icon={X} label={es ? "Cerrar" : "Close"} onClick={onClose} />
        </div>
        <div style={{ padding: 18, display: "flex", flexDirection: "column", gap: 16 }}>
          {pending ? (
            <>
              <p style={text}>
                {es
                  ? "Tu Telegram ya está vinculado. Falta que un admin apruebe tu cuenta: el bot te avisará y podrás pedir y votar."
                  : "Your Telegram is linked. An admin still has to approve your account: the bot will tell you, and then you can ask and vote."}
              </p>
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <Button variant="primary" onClick={onClose}>
                  {es ? "Entendido" : "Got it"}
                </Button>
              </div>
            </>
          ) : (
            <>
              <p style={text}>
                {es
                  ? "Para pedir títulos y votar necesitas vincular tu Telegram. Así el bot te avisa cuando llegue lo que pides."
                  : "To ask for titles and vote you need to link your Telegram. The bot then tells you when your request arrives."}
              </p>
              {error ? (
                <div role="alert" style={{ ...text, color: "var(--color-danger)" }}>
                  {error}
                </div>
              ) : expired ? (
                <p style={text}>{es ? "El código ha caducado." : "The code has expired."}</p>
              ) : (
                <>
                  <Button
                    variant="primary"
                    icon={Send}
                    disabled={!link}
                    onClick={() => link && openExternal(link.link)}
                    style={{ justifyContent: "center" }}
                  >
                    {es ? "Abrir Telegram" : "Open Telegram"}
                  </Button>
                  <div style={{ display: "grid", gap: 8 }}>
                    <span style={sub}>
                      {es ? "¿Telegram está en otro dispositivo? Envíale esto por privado a " : "Telegram on another device? Send this in a private chat to "}
                      <strong style={{ color: "var(--color-text)" }}>{link ? `@${link.bot.replace(/^@/, "")}` : "…"}</strong>
                    </span>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "8px 8px 8px 12px",
                        borderRadius: "var(--radius)",
                        background: "var(--color-surface-2)",
                      }}
                    >
                      <code style={{ flex: 1, minWidth: 0, fontSize: 14, color: "var(--color-text)", overflowWrap: "anywhere", userSelect: "all" }}>
                        {link?.command ?? "…"}
                      </code>
                      <Button size="sm" variant="ghost" icon={copied ? Check : Copy} disabled={!link} onClick={() => void copy()}>
                        {copied ? (es ? "Copiado" : "Copied") : es ? "Copiar" : "Copy"}
                      </Button>
                    </div>
                    <span style={sub}>
                      {es
                        ? "El código dura 10 minutos. Esta ventana se cierra sola en cuanto quede vinculado."
                        : "The code lasts 10 minutes. This window closes by itself once it's linked."}
                    </span>
                  </div>
                </>
              )}
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                {(error || expired) && (
                  <Button icon={RefreshCw} onClick={() => void newCode()}>
                    {es ? "Pedir otro código" : "Get a new code"}
                  </Button>
                )}
                <Button variant="ghost" onClick={onClose}>
                  {es ? "Más tarde" : "Later"}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

const text: React.CSSProperties = { margin: 0, fontSize: 14, lineHeight: 1.5, color: "var(--color-text)" };
const sub: React.CSSProperties = { fontSize: 12.5, lineHeight: 1.5, color: "var(--color-text-muted)" };
