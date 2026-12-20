import { requireAdminAuth } from '../../../../utils/auth'
import { mediaReplacementHandler } from '../../../../utils/media/replacementHandler'

export default mediaReplacementHandler('apply', requireAdminAuth)
