import { useEffect, useRef } from 'react';

interface ModalEntry {
  id: string;
  onClose: () => void;
}

const SENTINEL_FLAG = '__qingjiModalSentinel';

/**
 * 全局 LIFO 弹窗栈 + 单哨兵 History 管理：
 * - 解决「详情页点编辑（同帧关 A 开 B）」时旧弹窗 history.back() 异步触发 popstate 把新弹窗闪退的竞态；
 * - 解决「嵌套弹窗（如详情抽屉内再开子弹窗）」点击叉号或侧滑返回时，只关闭最顶层弹窗而不连带关闭底层弹窗。
 */
const modalStack: ModalEntry[] = [];
let hasSentinel = false;
let pendingProgrammaticBacks = 0;
let listenerBound = false;
let cleanupScheduled = false;
let seq = 0;

function isAtSentinel(): boolean {
  try {
    return Boolean(window.history.state && window.history.state[SENTINEL_FLAG] === true);
  } catch {
    return false;
  }
}

function pushSentinel(): void {
  if (hasSentinel && isAtSentinel()) return;
  try {
    window.history.pushState({ [SENTINEL_FLAG]: true }, '');
    hasSentinel = true;
  } catch {
    // 某些受限环境忽略
  }
}

function handleGlobalPopState(): void {
  if (pendingProgrammaticBacks > 0) {
    pendingProgrammaticBacks -= 1;
    // 若在程序回退期间又有新弹窗打开，重新补回哨兵
    if (modalStack.length > 0) {
      hasSentinel = isAtSentinel();
      if (!hasSentinel) pushSentinel();
    }
    return;
  }

  hasSentinel = isAtSentinel();
  const top = modalStack.pop();
  if (!top) return;

  // 若下方还有其他弹窗未关闭，立刻补回哨兵，保证下一次侧滑继续只关下一层
  if (modalStack.length > 0 && !hasSentinel) {
    pushSentinel();
  }

  top.onClose();
}

function ensureListenerBound(): void {
  if (listenerBound || typeof window === 'undefined') return;
  window.addEventListener('popstate', handleGlobalPopState);
  listenerBound = true;
}

function scheduleSentinelSync(): void {
  if (cleanupScheduled) return;
  cleanupScheduled = true;
  queueMicrotask(() => {
    cleanupScheduled = false;
    if (modalStack.length > 0) {
      // 同帧内已有新弹窗接管（例如详情页点「编辑」切到表单），保留哨兵、不做 history.back()
      if (!hasSentinel) pushSentinel();
      return;
    }
    // 所有弹窗均已通过 UI 按钮关闭，清理哨兵历史记录
    if (hasSentinel && isAtSentinel()) {
      hasSentinel = false;
      pendingProgrammaticBacks += 1;
      try {
        window.history.back();
      } catch {
        pendingProgrammaticBacks = Math.max(0, pendingProgrammaticBacks - 1);
      }
    } else {
      hasSentinel = false;
    }
  });
}

/**
 * 适配鸿蒙/安卓移动端屏幕边缘侧滑返回：
 * 弹窗打开时压入全局弹窗栈，边缘侧滑触发 popstate 时仅关闭最顶层弹窗而非退出 PWA。
 */
export function useModalBackHandler(isOpen: boolean, onClose: () => void, modalKey: string): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;

    ensureListenerBound();
    const entryId = `${modalKey}_${++seq}`;
    const entry: ModalEntry = {
      id: entryId,
      onClose: () => onCloseRef.current()
    };

    modalStack.push(entry);
    pushSentinel();

    return () => {
      const idx = modalStack.findIndex((item) => item.id === entryId);
      if (idx !== -1) {
        modalStack.splice(idx, 1);
      }
      scheduleSentinelSync();
    };
  }, [isOpen, modalKey]);
}
