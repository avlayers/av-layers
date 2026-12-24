// The API over the Alpine test forecast (scripts/fixtures/alps.ts). Production Wrangler main is unchanged.
import { ALPS_PRODUCT } from '../../../scripts/fixtures/alps-product';
import { createApp } from '../src/index';

/** @public Wrangler entry point, loaded by path. */
export default createApp({ products: { [ALPS_PRODUCT.modelId]: ALPS_PRODUCT } });
