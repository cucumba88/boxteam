import { useBackClose } from "../../lib/backClose";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, RefreshCw, Send, X } from "lucide-react";
import Button from "../../components/ui/Button";
import IconButton from "../../components/ui/IconButton";
import { openExternal } from "../../components/ApiKeysGuideLink";
import { pushToast } from "../../components/Toaster";
import { useIsMobile } from "../../hooks/useIsMobile";
import { call } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import {
  errorMessage,
  linksToOffer,
  type PeticionesProfile,
  type PeticionesStatus,
  type TelegramLink,
  type TelegramLogin,
} from "./types";
import { announcePeticionesAccountChange } from "./usePeticionesAccount";
import { useTelegramLogin } from "./useTelegramLogin";
import AccountTag from "../accounts/AccountTag";
import { forgetPostponed, isPostponed, onOpenTelegramLink, postpone } from "./telegramPrompt";

/** How often the open dialog checks whether Telegram got linked. */
const POLL_MS = 2500;

/** Mounted once in the main screen. Opens by itself, once, for a server the
 *  caller isn't in yet, and whenever something asks for it (openTelegramLink). */
export default function TelegramLinkPrompt({
  language,
  links,
  auto = true,
}: {
  language: AppLanguage;
  links: PeticionesStatus[];
  /** false: only when asked, as in the setup wizard. */
  auto?: boolean;
}) {
  /** FTP account whose Telegram is being connected. */
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => onOpenTelegramLink(setOpen), []);

  const offer = auto ? (linksToOffer(links).find((id) => !isPostponed(id)) ?? null) : null;
  const available = useTelegramLogin(open == null ? offer : null);
  useEffect(() => {
    if (open == null && offer != null && available) setOpen(offer);
  }, [open, offer, available]);

  const link = links.find((l) => l.account_id === open);
  if (open == null || !link) return null;
  return (
    <TelegramDialog
      key={open}
      language={language}
      accountId={open}
      linking={link.connected && !link.through}
      showFtp={links.length > 1}
      onDone={() => setOpen(null)}
      onClose={() => {
        postpone(open);
        setOpen(null);
      }}
    />
  );
}

/** Opens the bot and waits for the person to confirm there. */
function TelegramDialog({
  language,
  accountId,
  linking = false,
  showFtp = false,
  onDone,
  onClose,
}: {
  language: AppLanguage;
  accountId: number;
  /** Adds Telegram to the account already in use, instead of signing in. */
  linking?: boolean;
  showFtp?: boolean;
  onDone: () => void;
  onClose: () => void;
}) {
  useBackClose(onClose);
  const es = language === "es";
  const isMobile = useIsMobile();
  const [link, setLink] = useState<TelegramLink | null>(null);
  const [seen, setSeen] = useState(false);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  // An answer comes once: a new render must not drop one on its way.
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  }, [onDone]);

  const newCode = useCallback(async () => {
    setError("");
    setLink(null);
    setSeen(false);
    setExpired(false);
    try {
      setLink(await call<TelegramLink>(linking ? "link_peticiones_telegram" : "start_peticiones_telegram", { accountId }));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [accountId, linking]);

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

  // Confirming happens in Telegram: notice it here without a button.
  useEffect(() => {
    if (!link || expired || error) return;
    let alive = true;
    let checking = false;
    const finish = (username: string) => {
      alive = false;
      forgetPostponed(accountId);
      pushToast({ kind: "success", title: es ? "Telegram conectado" : "Telegram connected", subject: username });
      announcePeticionesAccountChange();
      done.current();
    };
    const check = async () => {
      if (linking) {
        const me = await call<PeticionesProfile>("get_peticiones_profile", { accountId });
        if (alive && me.telegram_linked) finish(me.username);
        return;
      }
      const login = await call<TelegramLogin>("poll_peticiones_telegram", { accountId });
      if (!alive) return;
      if (login.state === "ok") finish(login.status?.username ?? "");
      else if (login.state === "refused") setError(login.error ?? (es ? "No se ha podido entrar." : "Could not sign in."));
      else if (login.state === "expired") setExpired(true);
      else setSeen(login.seen);
    };
    const timer = window.setInterval(() => {
      if (checking) return;
      checking = true;
      // Without network for a moment: the next try may get through.
      check()
        .catch(() => undefined)
        .finally(() => {
          checking = false;
        });
    }, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [es, accountId, linking, link, expired, error]);

  useEffect(() => {
    // Capture phase: Escape closes this, not Settings or the dialog below.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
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

  const heading = es ? "Conecta tu Telegram" : "Connect your Telegram";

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
          <p style={text}>
            {es
              ? "Con tu Telegram pides títulos y votas, y el bot te avisa cuando llegan. No necesitas otra cuenta ni otra contraseña."
              : "With your Telegram you ask for titles and vote, and the bot tells you when they arrive. No other account or password needed."}
          </p>
          {error ? (
            <div role="alert" style={{ ...text, color: "var(--color-danger)" }}>
              {error}
            </div>
          ) : expired ? (
            <p style={text}>{es ? "El código ha caducado." : "The code has expired."}</p>
          ) : seen ? (
            <p role="status" style={text}>
              {es ? "Ya casi está: pulsa «Sí, entrar» en el chat con el bot." : "Almost there: press «Sí, entrar» in the chat with the bot."}
            </p>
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
                    ? "El código dura 10 minutos. Esta ventana se cierra sola en cuanto confirmes en Telegram."
                    : "The code lasts 10 minutes. This window closes by itself once you confirm in Telegram."}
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
        </div>
      </div>
    </div>,
    document.body,
  );
}

const text: React.CSSProperties = { margin: 0, fontSize: 14, lineHeight: 1.5, color: "var(--color-text)" };
const sub: React.CSSProperties = { fontSize: 12.5, lineHeight: 1.5, color: "var(--color-text-muted)" };
