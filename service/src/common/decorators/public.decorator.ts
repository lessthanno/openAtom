import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC_KEY = "isPublic";

/** Endpoint is public: no visitor token required, `req.user` is not populated. */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
