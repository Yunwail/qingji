import { useEffect, useRef } from 'react';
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
    ]).then(([echarts, charts, components, renderers]) => {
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

  optionRef.current = option;
  onChartReadyRef.current = onChartReady;
  onClickRef.current = onClick;

  // 实例生命周期：仅在挂载、isDark 切换或卸载时初始化/销毁
  useEffect(() => {
    let disposed = false;
    let instance: EChartsInstance | null = null;
    let resizeObserver: ResizeObserver | null = null;

    const handleResize = () => {
      instance?.resize();
    };

    void loadEChartsOnce().then((echarts) => {
      if (disposed || !containerRef.current) return;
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
  }, [isDark]);

  // 配置增量更新：option 变化时直接 setOption，不销毁重建 Canvas
  useEffect(() => {
    if (instanceRef.current && option) {
      instanceRef.current.setOption(option, { notMerge: true });
    }
  }, [option]);

  return <div ref={containerRef} className={className} />;
}
