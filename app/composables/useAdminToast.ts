let toastTimer: ReturnType<typeof setTimeout> | null = null

export const useAdminToast = () => {
  const toastMessage = useState<string>('admin-toast-message', () => '')

  const showToast = (msg: string, durationMs = 4000) => {
    toastMessage.value = msg
    if (toastTimer) {
      clearTimeout(toastTimer)
      toastTimer = null
    }
    if (durationMs > 0) {
      toastTimer = setTimeout(() => {
        toastMessage.value = ''
        toastTimer = null
      }, durationMs)
    }
  }

  const clearToast = () => {
    if (toastTimer) {
      clearTimeout(toastTimer)
      toastTimer = null
    }
    toastMessage.value = ''
  }

  return {
    toastMessage,
    showToast,
    clearToast,
  }
}
