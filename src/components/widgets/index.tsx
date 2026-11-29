import dynamic, {type DynamicOptionsLoadingProps} from 'next/dynamic';
import {type ComponentType, type FC, memo} from 'react';

import type {WidgetRenderer} from '../Markdown';

/** Every widget receives the JSON object written after its name in `:::widget name {...}`. */
export interface WidgetProps {
  params: Record<string, unknown>;
}

/**
 * Stands in for a widget while its code loads: an empty frame of a typical widget's height, so the
 * text below moves little when the widget arrives. Pre-rendered pages never show it (the server
 * rendered the widget and Next loads its chunk before hydrating); a course pane opened in the app does.
 */
const WidgetPlaceholder: FC<{failed: boolean}> = memo(({failed}) =>
  failed ? (
    <div className="border-danger-400/60 text-danger-200 my-3 rounded-lg border border-dashed p-3 text-[12px]">
      This widget did not load. Reload the page to try again.
    </div>
  ) : (
    <div aria-hidden className="border-ink-700 bg-ink-850 my-3 h-72 rounded-xl border" />
  ),
);
WidgetPlaceholder.displayName = 'WidgetPlaceholder';

/** `dynamic()` wants a plain render function. */
const loading = ({error}: DynamicOptionsLoadingProps): JSX.Element => <WidgetPlaceholder failed={error != null} />;

/**
 * Names must match src/lib/widgets.ts (the catalog problem authors see). Each widget is a chunk of
 * its own: a page uses a handful of the fifty and downloads only those.
 */
export const WIDGET_COMPONENTS: Record<string, ComponentType<WidgetProps>> = {
  'http-lifecycle': dynamic(() => import('./HttpLifecycle'), {loading}),
  'status-codes': dynamic(() => import('./StatusCodes'), {loading}),
  idempotency: dynamic(() => import('./Idempotency'), {loading}),
  'grpc-streams': dynamic(() => import('./GrpcStreams'), {loading}),
  'deadline-retry': dynamic(() => import('./DeadlineRetry'), {loading}),
  'kafka-partitions': dynamic(() => import('./KafkaPartitions'), {loading}),
  'consumer-groups': dynamic(() => import('./ConsumerGroups'), {loading}),
  'delivery-semantics': dynamic(() => import('./DeliverySemantics'), {loading}),
  'cache-aside': dynamic(() => import('./CacheAside'), {loading}),
  'token-bucket': dynamic(() => import('./TokenBucket'), {loading}),
  outbox: dynamic(() => import('./Outbox'), {loading}),
  'order-book': dynamic(() => import('./OrderBook'), {loading}),
  'percent-rollout': dynamic(() => import('./PercentRollout'), {loading}),
  // deep learning
  'softmax-stability': dynamic(() => import('./SoftmaxStability'), {loading}),
  sampling: dynamic(() => import('./Sampling'), {loading}),
  'attention-heatmap': dynamic(() => import('./AttentionHeatmap'), {loading}),
  'online-softmax': dynamic(() => import('./OnlineSoftmax'), {loading}),
  'kv-cache': dynamic(() => import('./KvCache'), {loading}),
  'paged-kv': dynamic(() => import('./PagedKv'), {loading}),
  'rope-rotation': dynamic(() => import('./RopeRotation'), {loading}),
  'model-size': dynamic(() => import('./ModelSize'), {loading}),
  'optimizer-paths': dynamic(() => import('./OptimizerPaths'), {loading}),
  'lr-schedule': dynamic(() => import('./LrSchedule'), {loading}),
  'grad-clip': dynamic(() => import('./GradClip'), {loading}),
  'norm-compare': dynamic(() => import('./NormCompare'), {loading}),
  'variance-cancellation': dynamic(() => import('./VarianceCancellation'), {loading}),
  'float-formats': dynamic(() => import('./FloatFormats'), {loading}),
  'bpe-merges': dynamic(() => import('./BpeMerges'), {loading}),
  'diffusion-noise': dynamic(() => import('./DiffusionNoise'), {loading}),
  'lora-rank': dynamic(() => import('./LoraRank'), {loading}),
  'moe-routing': dynamic(() => import('./MoeRouting'), {loading}),
  'dpo-loss': dynamic(() => import('./DpoLoss'), {loading}),
  'sequence-packing': dynamic(() => import('./SequencePacking'), {loading}),
  'int4-quant': dynamic(() => import('./Int4Quant'), {loading}),
  'nvfp4-block': dynamic(() => import('./Nvfp4Block'), {loading}),
  'stochastic-rounding': dynamic(() => import('./StochasticRounding'), {loading}),
  'speculative-decoding': dynamic(() => import('./SpeculativeDecoding'), {loading}),
  'grpo-advantages': dynamic(() => import('./GrpoAdvantages'), {loading}),
  'gqa-heads': dynamic(() => import('./GqaHeads'), {loading}),
  'zero-memory': dynamic(() => import('./ZeroMemory'), {loading}),
  'tensor-parallel': dynamic(() => import('./TensorParallel'), {loading}),
  'cuda-grid': dynamic(() => import('./CudaGrid'), {loading}),
  coalescing: dynamic(() => import('./Coalescing'), {loading}),
  roofline: dynamic(() => import('./Roofline'), {loading}),
  'warp-reduce': dynamic(() => import('./WarpReduce'), {loading}),
  'bank-conflicts': dynamic(() => import('./BankConflicts'), {loading}),
  'scan-sweep': dynamic(() => import('./ScanSweep'), {loading}),
  'tiled-matmul': dynamic(() => import('./TiledMatmul'), {loading}),
  'stream-timeline': dynamic(() => import('./StreamTimeline'), {loading}),
};

export const renderWidget: WidgetRenderer = (name, params) => {
  const Component = WIDGET_COMPONENTS[name];
  if (Component === undefined) {
    return (
      <div className="border-danger-400/60 text-danger-200 rounded-lg border border-dashed p-3 text-[12px]">
        unknown widget: {name}
      </div>
    );
  }
  return <Component params={params} />;
};
