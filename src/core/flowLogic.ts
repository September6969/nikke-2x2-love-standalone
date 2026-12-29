// 流程图与剧情推进中可独立复验的纯规则函数（避免界面闭包难以回归测试）。

export interface PrefabLineRule {
  keys: string[];
  target: number[];
}

/**
 * 判断预制体连线是否点亮（字段来源见 workspace/bind_ui.py 第 35–47 行）：
 * - line.keys 来自 ScenarioChoiceLine._conditionDialogIds（条件对白 ID 列表），
 *   因此点亮条件是这些对白键已实际走到（以 traversedEdges 的 choiceKey 为可持久化代理）。
 * - line.target 来自哪些 ScenarioChoiceScene._lines 反向引用了该线，并不是边的终点过滤条件。
 *   若按 target 过滤边终点，line 198（被隐藏节点 11051117 的 _lines 引用，8 个对白键对应 2201–2208
 *   全部指向尾声 11051116）会因没有已走边的 toGroup 属于 11051117 而永久无法点亮。
 * - 仅 keys 为空（全表只有 line 228）时退回目标节点已完成判定，不从目标完成状态反推分支历史。
 */
export function isPrefabLineActive(
  line: PrefabLineRule,
  takenEdges: Array<{ choiceKey?: string | null; toGroup: string }>,
  doneFlowIds: ReadonlySet<number>,
  flowIdByGroup: ReadonlyMap<string, number>,
): boolean {
  void flowIdByGroup;
  if (line.keys.length) {
    return takenEdges.some((e) => !!e.choiceKey && line.keys.includes(e.choiceKey));
  }
  return line.target.some((id) => doneFlowIds.has(id));
}

/**
 * 终端行携带多条候选 flowEdges 时只结算实际选中的一条可用边；
 * 单候选行原样返回（全表唯一多候选行为 Privaty Real Ending 第 146 行 [2201, 2301]）。
 */
export function selectStepFlowEdges<T extends { toGroup: string }>(
  candidates: T[],
  isTargetAvailable: (toGroup: string) => boolean,
): T[] {
  if (candidates.length <= 1) return candidates.slice();
  const available = candidates.find((fe) => isTargetAvailable(fe.toGroup));
  return [available ?? candidates[0]];
}

/** AUTO/FAST/点击推进的前置门禁：选项菜单或弹层可见时禁止推进。 */
export function canAdvanceNow(menuOpen: boolean, overlayOpen: boolean, finishing: boolean): boolean {
  return !menuOpen && !overlayOpen && !finishing;
}
