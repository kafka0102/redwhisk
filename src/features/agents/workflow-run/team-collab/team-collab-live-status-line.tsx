import type { ReactElement } from "react";

export interface TeamCollabLiveStatusLineProps {
  text: string;
}

/**
 * 小队协作运行态实时状态行：静态琥珀左轨 + 文字本体柔光扫过，无旋转图标。
 */
export function TeamCollabLiveStatusLine({
  text,
}: TeamCollabLiveStatusLineProps): ReactElement {
  return (
    <div className="tf-live-status" role="status">
      <p className="tf-live-status__text">{text}</p>
    </div>
  );
}
