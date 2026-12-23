import { createSlideRegistry, slideTypeDefinitions } from '@synapse/shared';

/** The server's slide type registry, built from the built-in types. */
export const slideRegistry = createSlideRegistry(slideTypeDefinitions);
