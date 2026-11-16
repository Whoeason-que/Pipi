import { useEffect, useRef, useState } from "react";
import { HoverCard } from "radix-ui";
import { useI18n } from "../i18n";
import { barVisual, type TurnNavigatorItem } from "./turn-navigator";

/**
 * 会话左缘的回合导航：每轮一根短横线，悬停预览该轮的用户消息与回复，点击跳转。
 * 外观与交互对齐 ZCode 的 ConversationTurnNavigator（悬停项与邻近项抬高成「山峰」，
 * 预览卡向右展开）；宽度门槛由消息区的容器查询裁决，见 messages.css。
 */
export default function TurnNavigator({
  items,
  activeIndex,
  onJump,
}: {
  items: TurnNavigatorItem[];
  /** 当前阅读的回合（跟随滚动）；未滚动到任何回合时为 undefined。 */
  activeIndex: number | undefined;
  onJump: (blockIndex: number) => void;
}) {
  const { t } = useI18n();
  const [interactionIndex, setInteractionIndex] = useState<number | undefined>(undefined);
  const railRef = useRef<HTMLDivElement | null>(null);
  const focusIndex = interactionIndex ?? activeIndex;

  // 回合很多时轨道内部会滚动：保证当前阅读的那一根始终留在轨道可视区。
  useEffect(() => {
    if (activeIndex === undefined) return;
    const rail = railRef.current;
    const item = rail?.querySelector<HTMLElement>(`[data-turn-index="${activeIndex}"]`);
    if (!rail || !item) return;
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < rail.scrollTop) rail.scrollTop = top;
    else if (bottom > rail.scrollTop + rail.clientHeight) {
      rail.scrollTop = bottom - rail.clientHeight;
    }
  }, [activeIndex]);

  return (
    <nav className="turn-nav" aria-label={t("chat.turnNavigatorLabel")}>
      <div
        ref={railRef}
        className="turn-nav-rail"
        onPointerLeave={() => setInteractionIndex(undefined)}
        onScroll={() => setInteractionIndex(undefined)}
      >
        {items.map((item, index) => {
          const distance = focusIndex === undefined ? undefined : Math.abs(index - focusIndex);
          const visual = barVisual(distance);
          const scrollActive = interactionIndex === undefined && index === activeIndex;
          return (
            <HoverCard.Root key={item.key} openDelay={120} closeDelay={80}>
              <HoverCard.Trigger asChild>
                <button
                  type="button"
                  className="turn-nav-item"
                  aria-label={t("chat.turnNavigatorJump", { index: String(index + 1) })}
                  aria-current={index === activeIndex ? "location" : undefined}
                  data-turn-index={index}
                  data-active={index === activeIndex ? "true" : "false"}
                  onClick={() => onJump(item.blockIndex)}
                  onPointerEnter={() => setInteractionIndex(index)}
                  onPointerLeave={() => setInteractionIndex(undefined)}
                  onFocus={() => setInteractionIndex(index)}
                  onBlur={() => setInteractionIndex(undefined)}
                >
                  <span
                    className="turn-nav-bar"
                    data-tone={visual.focused ? "focus" : "muted"}
                    style={{
                      // 运行中的那一轮保持最低可见度，滚走后也不至于从轨道里消失。
                      opacity: scrollActive
                        ? 0.9
                        : item.running
                          ? Math.max(visual.opacity, 0.72)
                          : visual.opacity,
                      transform: `scaleX(${visual.scaleX})`,
                    }}
                  />
                </button>
              </HoverCard.Trigger>
              <HoverCard.Portal>
                <HoverCard.Content
                  className="turn-nav-card"
                  side="right"
                  align="start"
                  sideOffset={10}
                  collisionPadding={8}
                >
                  <p className="turn-nav-card-user">{item.userPreview}</p>
                  <p
                    className={`turn-nav-card-assistant${item.assistantPreviewKind === "text" ? "" : " is-muted"}`}
                  >
                    {item.assistantPreview}
                  </p>
                </HoverCard.Content>
              </HoverCard.Portal>
            </HoverCard.Root>
          );
        })}
      </div>
    </nav>
  );
}
