<script setup lang="ts">
import type { EpkChannelRow } from './EpkTechnicalRiderTab.vue'

defineProps<{
  contactEmail: string
  channelList: EpkChannelRow[]
}>()
</script>

<template>
  <div class="hidden print:block text-black bg-white p-4 space-y-6 text-xs font-sans">
    <!-- Print Header -->
    <div class="border-b-2 border-black pb-4 flex items-center justify-between">
      <div>
        <h1 class="text-2xl font-bold tracking-wide">DET 7<span class="lowercase">:e</span> GUNGET — TEKNISK RIDER & SCENPLOT</h1>
        <p class="text-xs text-gray-700">4 musiker • Äkta Chicagoblues & Träskrock • www.det7egunget.se • {{ contactEmail }}</p>
      </div>
      <div class="text-right text-[10px] text-gray-600 font-mono">
        Utskriftsdatum: {{ new Date().toLocaleDateString('sv-SE') }}
      </div>
    </div>

    <!-- Quick Facts in Print -->
    <div class="grid grid-cols-4 gap-2 text-[11px] bg-gray-100 p-3 rounded border border-gray-300">
      <div><strong>Sättning:</strong> 4 musiker</div>
      <div><strong>Scenyta:</strong> Minst 4 x 3 meter</div>
      <div><strong>Ström:</strong> 2x 230V 10A jordat</div>
      <div><strong>Monitorer:</strong> 4 linjer (AUX 1–4)</div>
    </div>

    <!-- Print Stage Plot -->
    <div class="border border-black p-4 rounded text-center space-y-3">
      <div class="text-[10px] uppercase font-bold tracking-widest text-gray-500 border-b border-gray-300 pb-1">
        ▲ BAKRE SCENVÄGG / UPSTAGE ▲
      </div>
      <div class="grid grid-cols-3 gap-4 py-2 items-center">
        <div class="border border-gray-400 p-2 rounded">
          <strong class="block text-xs">BAS: BOSSE</strong>
          <span class="text-[10px] block">Ampeg basstärkare (DI ut)</span>
          <span class="text-[10px] block">Sångmick SM58</span>
          <span class="text-[10px] font-bold block mt-1">Monitor AUX 3 • 230V</span>
        </div>
        <div class="space-y-3">
          <div class="border border-gray-400 p-2 rounded">
            <strong class="block text-xs">TRUMMOR: JONAS</strong>
            <span class="text-[10px] block">Ludwig trumset på matta (min 2x2m)</span>
            <span class="text-[10px] font-bold block mt-1">Monitor AUX 4 • 230V</span>
          </div>
          <div class="border-2 border-black p-2 rounded bg-gray-50">
            <strong class="block text-xs">SÅNG & MUNSPEL: JANIS</strong>
            <span class="text-[10px] block">Shure 55SH/SM58 bomstativ</span>
            <span class="text-[10px] block">Munspelsstärkare / DI</span>
            <span class="text-[10px] font-bold block mt-1">Monitor AUX 1 • 230V</span>
          </div>
        </div>
        <div class="border border-gray-400 p-2 rounded">
          <strong class="block text-xs">GITARR: MARCUS</strong>
          <span class="text-[10px] block">Fender Tweed (mikad)</span>
          <span class="text-[10px] block">Sångmick SM58</span>
          <span class="text-[10px] font-bold block mt-1">Monitor AUX 2 • 230V</span>
        </div>
      </div>
      <div class="text-[10px] uppercase font-bold tracking-widest text-gray-900 border-t border-gray-300 pt-1">
        ▼ SCENKANT / PUBLIK (FRONT OF HOUSE) ▼
      </div>
    </div>

    <!-- Print Input Patch Table -->
    <div>
      <h3 class="font-bold text-sm uppercase mb-2 border-b border-gray-300 pb-1">Kanallista / Input Patch (13 Kanaler)</h3>
      <table class="w-full text-left border-collapse border border-gray-400 text-[10px]">
        <thead>
          <tr class="bg-gray-200">
            <th class="border border-gray-400 px-2 py-1 w-8 text-center">Ch</th>
            <th class="border border-gray-400 px-2 py-1">Instrument</th>
            <th class="border border-gray-400 px-2 py-1">Önskad Mick / DI</th>
            <th class="border border-gray-400 px-2 py-1">Stativ</th>
            <th class="border border-gray-400 px-2 py-1">Monitor & Notering</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in channelList" :key="r.ch">
            <td class="border border-gray-400 px-2 py-1 text-center font-bold">{{ r.ch }}</td>
            <td class="border border-gray-400 px-2 py-1 font-semibold">{{ r.source }}</td>
            <td class="border border-gray-400 px-2 py-1">{{ r.mic }}</td>
            <td class="border border-gray-400 px-2 py-1">{{ r.stand }}</td>
            <td class="border border-gray-400 px-2 py-1">{{ r.notes }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Print Backline & Hospitality Summary -->
    <div class="grid grid-cols-2 gap-4 text-[10px] pt-2 border-t border-gray-300">
      <div>
        <strong class="block mb-1">Backline & Teknik:</strong>
        <p>Bandet har med gitarr- och basstärkare, personliga instrument och trumset. Arrangören ordnar PA, 4 monitorlinjer och mickar/DI enligt lista.</p>
      </div>
      <div>
        <strong class="block mb-1">Hospitality & Tider:</strong>
        <p>Ankomst ca 2h före dörröppning. Varm mat för 4 personer, kaffe och vatten i låsbar loge. Kontakt: {{ contactEmail }}</p>
      </div>
    </div>
  </div>
</template>
