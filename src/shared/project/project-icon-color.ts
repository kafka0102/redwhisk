/**
 * 项目首字母方块/圆点背景色板与取色逻辑。
 *
 * 设计取舍：RedWhisk 设计系统是极简黑白灰 token 体系，没有多色装饰 token；
 * 项目标识需要多色用于视觉区分，因此在此维护一个独立的可区分色板，
 * 而不是强行复用极简 token。色相均匀分散、明度统一，白字字母在浅色与深色面板上都可读。
 *
 * 取色逻辑：DJB2 风格散列（乘 31 累加）混合 id、name、path，分布近似均匀；
 * 项目身份不变则颜色稳定，不随列表顺序波动。
 */
export const PROJECT_ICON_COLORS = [
  "#2563eb", // 蓝
  "#0891b2", // 青
  "#16a34a", // 绿
  "#059669", // 翠
  "#65a30d", // 黄绿
  "#d97706", // 琥珀
  "#ea580c", // 橙
  "#dc2626", // 红
  "#e11d48", // 玫红
  "#7c3aed", // 紫
  "#4f46e5", // 靛
  "#475569", // 石板
] as const;

export interface ProjectIconColorInput {
  id: number;
  name: string;
  path: string;
}

/**
 * 根据项目身份生成稳定的标识背景色。
 */
export function getProjectIconColor(project: ProjectIconColorInput): string {
  const source = `${project.id}:${project.name}:${project.path}`;
  let hash = 0;

  for (const character of source) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }

  return PROJECT_ICON_COLORS[hash % PROJECT_ICON_COLORS.length];
}
