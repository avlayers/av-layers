/** The slider for the opacity of the layer. It loads with the picker. */
import { mix } from '@av/air/math';
import { OPACITY, render, S } from '@av/state';
import { slider } from '../dom/touch.ts';
import { fadeTo } from './commands.ts';

const FADE_STEP = 0.1;
slider('fade', {
  move({ x }) {
    fadeTo(mix(...OPACITY, x));
    render();
  },
  step: by => fadeTo(S.map.opacity + by * FADE_STEP)
});
