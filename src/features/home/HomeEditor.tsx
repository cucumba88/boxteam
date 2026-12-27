import { Bookmark, CalendarClock, Clapperboard, Clock, Download, Inbox, List, ListVideo, Sparkles, type LucideIcon } from "lucide-react";
import { formSelectStandard } from "../../lib/formStyles";
import { t } from "../../utils/i18n";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { usePrefs, writePrefs } from "../../utils/userPrefs";
import { useAllLists } from "../lists/useLists";
import { usePeticionesLinks } from "../peticiones/usePeticionesAccount";
import OrderRow, { useMoved } from "../settings/OrderRow";
import { GROUP_BLOCKS, HOME_CARDS, HOME_ROWS, moveBlock, type HomeBlock, type HomePrefs } from "./homeBlocks";
import "./home.css";

const ICONS: Record<HomeBlock, LucideIcon> = {
  since: CalendarClock,
  downloads: Download,
  requests: Inbox,
  followed: Bookmark,
  recent: Clock,
  foryou: Sparkles,
  released: Clapperboard,
  lists: List,
  list: ListVideo,
};
const NOTES: Partial<Record<HomeBlock, "home.onlyDownloading" | "home.pickList">> = {
  downloads: "home.onlyDownloading",
  list: "home.pickList",
};

/** What «Inicio» shows and in what order: on the page itself, in Ajustes and
 *  in the welcome. */
export default function HomeEditor({ language }: { language: AppLanguage }) {
  const { home } = usePrefs();
  const { connected } = usePeticionesLinks();
  const { value: lists } = useAllLists(connected);
  const { list, live, announce } = useMoved(language);
  const save = (patch: Partial<HomePrefs>) => writePrefs({ home: { ...home, ...patch } });
  const shown = home.blocks.filter(({ id }) => connected.length > 0 || !GROUP_BLOCKS.includes(id));

  const group = (title: string, ids: readonly HomeBlock[]) => {
    const rows = shown.filter(({ id }) => ids.includes(id));
    const present = rows.map(({ id }) => id);
    return (
      <>
        <h4>{title}</h4>
        <ul>
          {rows.map(({ id, on }, i) => {
            const name = t(language, `home.${id}`);
            // Once on, the choice itself is right below.
            const note = id === "list" && on ? undefined : NOTES[id];
            return (
              <OrderRow
                key={id}
                language={language}
                id={id}
                icon={ICONS[id]}
                name={name}
                note={note && t(language, note)}
                first={i === 0}
                last={i === rows.length - 1}
                onMove={(by) => {
                  const blocks = moveBlock(home.blocks, present, id, by);
                  if (blocks === home.blocks) return;
                  save({ blocks });
                  announce(id, by, name, i + by + 1, rows.length);
                }}
                toggle={{
                  label: t(language, "home.show", { name }),
                  on,
                  onChange: (next) => save({ blocks: home.blocks.map((block) => (block.id === id ? { id, on: next } : block)) }),
                }}
              />
            );
          })}
        </ul>
      </>
    );
  };

  const value = home.list ? `${home.list.account}:${home.list.id}` : "";
  const known = lists?.some(({ accountId, card }) => `${accountId}:${card.id}` === value);
  return (
    <div ref={list} className="menu-editor-lists">
      {group(t(language, "home.cards"), HOME_CARDS)}
      {group(t(language, "home.rows"), HOME_ROWS)}
      {shown.some(({ id, on }) => id === "list" && on) && (
        <label className="home-pick">
          <span>{t(language, "home.whichList")}</span>
          {lists?.length === 0 ? (
            <small>{t(language, "home.noLists")}</small>
          ) : (
            <select
              style={formSelectStandard}
              value={known ? value : ""}
              onChange={(e) => {
                const [account, id] = e.target.value.split(":").map(Number);
                save({ list: { account, id } });
              }}
            >
              {!known && <option value="" disabled>{t(language, "home.pickList")}</option>}
              {lists?.map(({ accountId, card }) => (
                <option key={`${accountId}:${card.id}`} value={`${accountId}:${card.id}`}>{card.name}</option>
              ))}
            </select>
          )}
        </label>
      )}
      {live}
    </div>
  );
}
