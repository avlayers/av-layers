// The API with the Alpine test forecast (alps.ts).
import { createApp } from '../../apps/api/src/index';
import { ALPS_PRODUCT } from './alps-product';

/** @public Wrangler entry point, loaded by path. */
export default createApp({ products: { [ALPS_PRODUCT.modelId]: ALPS_PRODUCT } });
