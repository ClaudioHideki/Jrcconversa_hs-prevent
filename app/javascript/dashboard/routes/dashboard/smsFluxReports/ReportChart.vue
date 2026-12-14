<script setup>
import { ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { Chart, registerables } from 'chart.js';

const props = defineProps({
  title: { type: String, required: true },
  data: { type: Object, required: true },
  type: { type: String, default: 'bar' },
});
Chart.register(...registerables);
const canvas = ref(null);
let chart;
const draw = () => {
  chart?.destroy();
  chart = new Chart(canvas.value, {
    type: props.type,
    data: props.data,
    options: { responsive: true, maintainAspectRatio: false, animation: false },
  });
};
onMounted(draw);
watch(() => props.data, draw);
onBeforeUnmount(() => chart?.destroy());
defineExpose({ image: () => chart?.toBase64Image() });
</script>

<template>
  <section class="rounded-xl border border-n-weak bg-n-solid-1 p-4">
    <h3 class="mb-3 text-sm font-medium text-n-slate-12">{{ title }}</h3>
    <div class="relative h-56">
      <canvas ref="canvas" :aria-label="title" role="img" />
    </div>
  </section>
</template>
