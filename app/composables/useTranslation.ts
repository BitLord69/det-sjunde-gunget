/**
 * Composable för att översätta texter från svenska till engelska i adminpanelen.
 * 
 * Använder Google Gemini AI om nyckel finns, annars sömlös fallback till översättnings-API.
 */
export const useTranslation = () => {
  const isTranslating = ref(false)
  const activeField = ref<string | null>(null)
  const { showToast } = useAdminToast()

  const translate = async (
    text: string,
    fieldId?: string
  ): Promise<string> => {
    if (!text || !text.trim()) {
      throw new Error('Fyll i den svenska texten först!')
    }

    isTranslating.value = true
    if (fieldId) activeField.value = fieldId

    try {
      const res = await $fetch<{ success: boolean; text: string; engine?: string }>('/api/admin/translate', {
        method: 'POST',
        body: { text: text.trim() },
      })

      if (res && res.text) {
        return res.text
      }
      throw new Error('Inget översättningssvar erhölls.')
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Kunde inte översätta texten'
      throw new Error(msg, { cause: err })
    } finally {
      isTranslating.value = false
      if (fieldId) activeField.value = null
    }
  }

  const isFieldTranslating = (fieldId: string) => {
    return isTranslating.value && activeField.value === fieldId
  }

  const translateField = async (
    sourceText: string,
    targetSetter: (val: string) => void,
    fieldId: string,
    notify: (msg: string) => void = showToast,
  ) => {
    if (!sourceText || !sourceText.trim()) {
      notify('⚠️ Fyll i det svenska fältet först!')
      return
    }
    try {
      notify('⏳ Översätter till engelska med AI...')
      const res = await translate(sourceText, fieldId)
      targetSetter(res)
      notify('✓ Översatt till engelska!')
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Kunde inte översätta'
      notify(`⚠️ ${msg}`)
    }
  }

  return {
    isTranslating,
    activeField,
    translate,
    translateField,
    isFieldTranslating,
  }
}
