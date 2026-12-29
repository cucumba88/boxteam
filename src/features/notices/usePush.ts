import { useCallback, useEffect, useState } from "react";
import { call } from "../../lib/transport";
import type { AppLanguage } from "../../utils/mediaLanguage";
import { pushInfo, pushState, turnPushOff, turnPushOn, type PushState, type PushTopic, type PushTopicName } from "./push";

export interface UsePushReturn {
  /** `null` while loading. */
  state: PushState | null;
  topics: PushTopic[];
  busy: boolean;
  error: string;
  setOn: (on: boolean) => Promise<void>;
  setTopic: (topic: PushTopicName, on: boolean) => Promise<void>;
  /** The bell or Telegram changed what is on here. */
  reload: () => void;
}

/** Push on this device, and which types, for Settings. Only in web mode. */
export function usePush(language: AppLanguage): UsePushReturn {
  const [state, setState] = useState<PushState | null>(null);
  const [key, setKey] = useState("");
  const [topics, setTopics] = useState<PushTopic[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));

  const reload = useCallback(() => {
    pushInfo().then((info) => {
      setKey(info.key);
      setTopics(info.topics);
    }, fail);
  }, []);

  useEffect(() => {
    reload();
    const look = () => void pushState().then(setState, () => setState("unsupported"));
    look();
    // Back from the browser's own settings.
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [reload]);

  const setOn = async (on: boolean) => {
    setBusy(true);
    setError("");
    try {
      if (on) setState(await turnPushOn(key, language));
      else {
        await turnPushOff();
        setState("off");
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const setTopic = async (topic: PushTopicName, on: boolean) => {
    const before = topics;
    setError("");
    setTopics(topics.map((t) => (t.topic === topic ? { ...t, on } : t)));
    try {
      setTopics(await call<PushTopic[]>("set_push_topic", { topic, enabled: on }));
    } catch (e) {
      setTopics(before);
      fail(e);
    }
  };

  return { state, topics, busy: busy || !key, error, setOn, setTopic, reload };
}
