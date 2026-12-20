import { requireAdminAuth } from '../../../../../utils/auth'
import { mediaLibraryHandler } from '../../../../../utils/media/libraryHandler'

export default mediaLibraryHandler('usage', requireAdminAuth)
