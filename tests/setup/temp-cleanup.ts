import { afterAll } from 'vitest';
import { removeTempDirs } from '../helpers/temp';

afterAll(removeTempDirs);
