import { loadConfig } from '@netted/shared';
import { startService } from '@netted/shared/service';

const { SOLVER_NAME } = loadConfig();
startService(SOLVER_NAME, SOLVER_NAME === 'solver-b' ? 4013 : 4003);
