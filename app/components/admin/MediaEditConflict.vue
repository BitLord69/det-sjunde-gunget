<script setup lang="ts">
defineProps<{ image?: string | null; ready: boolean; pending: boolean }>()
defineEmits<{ refresh: []; review: [keepChanges: boolean] }>()
</script>

<template>
  <div role="alert" class="space-y-3 rounded-xl border border-primary bg-base-200 p-4 text-sm">
    <strong>Posten har ändrats. Ditt utkast finns kvar.</strong>
    <template v-if="ready">
      <img v-if="image" :src="image" alt="Aktuell bild" class="max-h-32 max-w-full rounded-lg object-contain" referrerpolicy="no-referrer">
      <p v-else>Posten har ingen bild just nu.</p>
      <p>Båda valen hämtar aktuell bild. Om du behåller dina ändringar läggs de på den senaste versionen för granskning. Inget sparas automatiskt.</p>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="btn btn-primary" @click="$emit('review', true)">Behåll övriga ändringar</button>
        <button type="button" class="btn btn-outline" @click="$emit('review', false)">Ersätt utkastet med senaste versionen</button>
      </div>
    </template>
    <button v-else type="button" class="btn btn-outline" :disabled="pending" @click="$emit('refresh')">
      {{ pending ? 'Hämtar…' : 'Hämta aktuella uppgifter' }}
    </button>
  </div>
</template>
