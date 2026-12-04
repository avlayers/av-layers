import { WRF_ZARR_FIXTURE } from '../../../scripts/fixtures/wrf-zarr-product.js';
import { createApp } from '../src/index';

/** @public Wrangler entry point, loaded by path. */
export default createApp({ products: { [WRF_ZARR_FIXTURE.modelId]: WRF_ZARR_FIXTURE } });
