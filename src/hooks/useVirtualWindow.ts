import { useState, useEffect, useCallback, RefObject } from 'react';

export interface UseVirtualGridOptions {
  totalItems: number;
  columns: number;
  rowHeight: number;
  containerRef: RefObject<HTMLElement>;
  overscan?: number;
}

export interface UseVirtualGridResult {
  virtualHeight: number;
  offsetY: number;
  startIndex: number;
  endIndex: number;
  startRow: number;
  endRow: number;
  totalRows: number;
  scrollToIndex: (index: number) => void;
}

/**
 * Lightweight, high-performance row-windowing virtualizer for Grid layouts.
 * Computes exact start and end item indices based on container scroll and row height.
 * Zero external dependencies; 60fps in Tauri WebView2 and browsers.
 */
export function useVirtualGrid({
  totalItems,
  columns,
  rowHeight,
  containerRef,
  overscan = 2,
}: UseVirtualGridOptions): UseVirtualGridResult {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);

  const safeCols = Math.max(1, columns);
  const totalRows = Math.ceil(totalItems / safeCols);
  const virtualHeight = totalRows * rowHeight;

  const containerNode = containerRef.current;

  useEffect(() => {
    const el = containerNode || containerRef.current;
    if (!el) return;

    let frameId: number | null = null;
    const handleScroll = () => {
      if (frameId !== null) cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => {
        if (el) setScrollTop(el.scrollTop);
      });
    };

    const handleResize = () => {
      if (el) setViewportHeight(el.clientHeight || 600);
    };

    handleResize();
    setScrollTop(el.scrollTop);
    el.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('resize', handleResize, { passive: true });

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId);
      el.removeEventListener('scroll', handleScroll);
      window.removeEventListener('resize', handleResize);
    };
  }, [containerRef, containerNode, totalItems]);

  const maxValidScrollTop = Math.max(0, virtualHeight - viewportHeight);
  const effectiveScrollTop = Math.min(scrollTop, maxValidScrollTop);
  const startRow = Math.max(0, Math.floor(effectiveScrollTop / rowHeight) - overscan);
  const endRow = Math.min(totalRows, Math.ceil((effectiveScrollTop + viewportHeight) / rowHeight) + overscan);
  const offsetY = startRow * rowHeight;

  const startIndex = startRow * safeCols;
  const endIndex = Math.min(totalItems, endRow * safeCols);

  const scrollToIndex = useCallback(
    (index: number) => {
      const el = containerRef.current;
      if (!el || index < 0) return;

      const targetRow = Math.floor(index / safeCols);
      const rowTop = targetRow * rowHeight;
      const rowBottom = rowTop + rowHeight;
      const currentScrollTop = el.scrollTop;
      const currentHeight = el.clientHeight || viewportHeight;

      if (rowTop < currentScrollTop) {
        el.scrollTop = rowTop;
      } else if (rowBottom > currentScrollTop + currentHeight) {
        el.scrollTop = rowBottom - currentHeight;
      }
    },
    [containerRef, safeCols, rowHeight, viewportHeight]
  );

  return {
    virtualHeight,
    offsetY,
    startIndex,
    endIndex,
    startRow,
    endRow,
    totalRows,
    scrollToIndex,
  };
}

export interface UseVirtualListOptions {
  totalItems: number;
  rowHeight: number;
  containerRef: RefObject<HTMLElement>;
  overscan?: number;
}

/**
 * Lightweight row-windowing virtualizer for 1D Table and List layouts.
 */
export function useVirtualList({
  totalItems,
  rowHeight,
  containerRef,
  overscan = 4,
}: UseVirtualListOptions) {
  const gridRes = useVirtualGrid({
    totalItems,
    columns: 1,
    rowHeight,
    containerRef,
    overscan,
  });

  return {
    virtualHeight: gridRes.virtualHeight,
    offsetY: gridRes.offsetY,
    startIndex: gridRes.startRow,
    endIndex: gridRes.endRow,
    totalRows: gridRes.totalRows,
    scrollToIndex: gridRes.scrollToIndex,
  };
}
