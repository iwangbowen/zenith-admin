/** 仿真画布滚动与边匹配助手（原 WorkflowSimulationDrawer.tsx 内嵌）。 */
import type { WorkflowSimulationResult } from '@zenith/shared/workflow';

export interface SelectedSimulationBranch {
  id: string;
  name: string;
  branchNodeKeys: string[];
  branchNodeName: string;
  childNodeKeys: string[];
}

export function cssAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function keepNodeVisibleInCanvas(canvas: HTMLElement, target: HTMLElement): void {
  const canvasRect = canvas.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const margin = 48;
  let topDelta = 0;
  let leftDelta = 0;

  if (targetRect.top < canvasRect.top + margin) {
    topDelta = targetRect.top - canvasRect.top - margin;
  } else if (targetRect.bottom > canvasRect.bottom - margin) {
    topDelta = targetRect.bottom - canvasRect.bottom + margin;
  }

  if (targetRect.left < canvasRect.left + margin) {
    leftDelta = targetRect.left - canvasRect.left - margin;
  } else if (targetRect.right > canvasRect.right - margin) {
    leftDelta = targetRect.right - canvasRect.right + margin;
  }

  if (topDelta !== 0 || leftDelta !== 0) {
    canvas.scrollBy({ top: topDelta, left: leftDelta, behavior: 'smooth' });
  }
}

export function edgeMatchesSelectedBranch(
  edge: WorkflowSimulationResult['edgeResults'][number],
  selectedBranch: SelectedSimulationBranch,
): boolean {
  if (!edge.sourceKey || !selectedBranch.branchNodeKeys.includes(edge.sourceKey)) return false;
  if (edge.targetKey && selectedBranch.childNodeKeys.includes(edge.targetKey)) return true;
  return edge.label === selectedBranch.name;
}
