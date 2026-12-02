import { useMemo } from "react";
import { IconClose, IconGlobe } from "../../icons";
import { useI18n } from "../../i18n";
import { browserHost, type BrowserVisit } from "./visits";

/** 空态下的最近访问列表；只负责展示与点击回调，读写由面板容器拥有。 */
export default function BrowserRecentVisits({
  visits,
  onOpen,
  onRemove,
}: {
  visits: BrowserVisit[];
  onOpen: (url: string) => void;
  onRemove: (url: string) => void;
}) {
  const { t, locale } = useI18n();
  const formatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }),
    [locale],
  );
  return (
    <section className="browser-recent" aria-label={t("inspector.browserRecent")}>
      <h3>{t("inspector.browserRecent")}</h3>
      <ul>
        {visits.map((visit) => (
          <li key={visit.url}>
            <button
              type="button"
              className="browser-recent-open"
              title={visit.url}
              onClick={() => onOpen(visit.url)}
            >
              <IconGlobe />
              <span className="browser-recent-copy">
                <span className="browser-recent-title">
                  {visit.title || browserHost(visit.url)}
                </span>
                <span className="browser-recent-url">{visit.url}</span>
              </span>
              <time dateTime={new Date(visit.lastVisitedAt).toISOString()}>
                {formatter.format(visit.lastVisitedAt)}
              </time>
            </button>
            <button
              type="button"
              className="icon-btn compact browser-recent-remove"
              aria-label={t("inspector.browserRecentRemove")}
              title={t("inspector.browserRecentRemove")}
              onClick={() => onRemove(visit.url)}
            >
              <IconClose />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
