import { PRODUCT_NAME } from './productName'
import { getPayload } from 'payload'
import config from '@payload-config'
import { schoolNameForRender } from './systemFlags'

/**
 * Auth-page titles keep their existing wording when no school name is configured. `absolute`: the
 * layout's "<page> · product" template must not be added to a title that already names the product.
 */
export async function schoolPageMetadata(fallback = PRODUCT_NAME) {
  const name = await schoolNameForRender(await getPayload({ config }))
  return { title: { absolute: name ? `${name} — ${PRODUCT_NAME}` : fallback } }
}
