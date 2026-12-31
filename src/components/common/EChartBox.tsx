import { useEffect, useRef, useState } from 'react';
import type { ExportableEChart } from '../../utils/sciExport';

type EChartsCoreModule = typeof import('echarts/core');
type EChartsInstance = ReturnType<EChartsCoreModule['init']>;

let echartsReadyPromise: Promise<EChartsCoreModule> | null = null;

function loadEChartsOnce(): Promise<EChartsCoreModule> {
  if (!echartsReadyPromise) {
    echartsReadyPromise = Promise.all([
      import('echarts/core'),
      import('echarts/charts'),
      import('echarts/components'),
      import('echarts/renderers')
    ])
      .then(([echarts, charts, components, renderers]) => {
        echarts.use([
          charts.LineChart,
          charts.BarChart,
          charts.PieChart,
          charts.ScatterChart,
          components.TooltipComponent,
          components.GridComponent,
          components.LegendComponent,
          components.MarkLineComponent,
          components.MarkPointComponent,
          renderers.CanvasRenderer
        ]);
        return echarts;
      })
      .catch((err) => {
        echartsReadyPromise = null;
        throw err;
      });
  }
  return echartsReadyPromise;
}

export interface EChartBoxProps {
  option: Record<string, unknown> | null;
  isDark?: boolean;
  className?: string;
  onChartReady?: (instance: ExportableEChart | null) => void;
  onClick?: (params: unknown) => void;
}

/**
 * 统一 ECharts 按需渲染容器：
 * - 单例懒加载 echarts/core，消除各模块重复动态 import 与生命周期样板
 * - option 变化时仅执行 setOption(..., { notMerge: true })，仅在 isDark 切换或卸载时重建/销毁实例
 * - 通过 onChartReady 暴露实例，无痛兼容高清 PNG 导出（exportEChartPng）与点击下钻事件
 */
export function EChartBox({
  option,
  isDark = false,
  className = 'w-full h-56',
  onChartReady,
  onClick
}: EChartBoxProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<EChartsInstance | null>(null);
  const optionRef = useRef<Record<string, unknown> | null>(option);
  const onChartReadyRef = useRef(onChartReady);
  const onClickRef = useRef(onClick);
  const [loadError, setLoadError] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  optionRef.current = option;
  onChartReadyRef.current = onChartReady;
  onClickRef.current = onClick;

  // 实例生命周期：仅在挂载、isDark 切换、手动重试或卸载时初始化/销毁
  useEffect(() => {
    let disposed = false;
    let instance: EChartsInstance | null = null;
    let resizeObserver: ResizeObserver | null = null;

    const handleResize = () => {
      instance?.resize();
    };

    loadEChartsOnce()
      .then((echarts) => {
        if (disposed || !containerRef.current) return;
        setLoadError(false);
        instance = echarts.init(containerRef.current);
        instanceRef.current = instance;

        if (optionRef.current) {
          instance.setOption(optionRef.current, { notMerge: true });
        }

        instance.on('click', (params: unknown) => {
          onClickRef.current?.(params);
        });

        onChartReadyRef.current?.(instance as unknown as ExportableEChart);

        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => {
            instance?.resize();
          });
          resizeObserver.observe(containerRef.current);
        }
        window.addEventListener('resize', handleResize);
      })
      .catch(() => {
        if (!disposed) {
          setLoadError(true);
        }
      });

    return () => {
      disposed = true;
      window.removeEventListener('resize', handleResize);
      resizeObserver?.disconnect();
      onChartReadyRef.current?.(null);
      if (instance) {
        instance.dispose();
        instance = null;
      }
      instanceRef.current = null;
    };
  }, [isDark, retryTick]);

  // 配置增量更新：option 变化时直接 setOption，无数据时清空画布防残留
  useEffect(() => {
    if (!instanceRef.current) return;
    if (option) {
      instanceRef.current.setOption(option, { notMerge: true });
    } else {
      instanceRef.current.clear();
    }
  }, [option]);

  if (loadError) {
    return (
      <div
        className={`${className} flex flex-col items-center justify-center gap-2 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/70 px-4 text-center`}
      >
        <div className="text-xs text-slate-500 dark:text-slate-400">图表引擎加载失败，请检查网络后重试</div>
        <button
          type="button"
          onClick={() => {
            setLoadError(false);
            setRetryTick((t) => t + 1);
          }}
          className="px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold active:scale-95 transition"
        >
          重试加载图表
        </button>
      </div>
    );
  }

  return <div ref={containerRef} className={className} />;
}
