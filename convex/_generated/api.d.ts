/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as admin_node from "../admin_node.js";
import type * as admin_ops from "../admin_ops.js";
import type * as auth from "../auth.js";
import type * as auth_node from "../auth_node.js";
import type * as cycles_ops from "../cycles_ops.js";
import type * as data from "../data.js";
import type * as finance_ops from "../finance_ops.js";
import type * as gateway from "../gateway.js";
import type * as http from "../http.js";
import type * as inventory_ops from "../inventory_ops.js";
import type * as lib_aggregate from "../lib/aggregate.js";
import type * as lib_allocation from "../lib/allocation.js";
import type * as lib_audit from "../lib/audit.js";
import type * as lib_constants from "../lib/constants.js";
import type * as lib_cost_engine from "../lib/cost_engine.js";
import type * as lib_crud from "../lib/crud.js";
import type * as lib_crypto from "../lib/crypto.js";
import type * as lib_db from "../lib/db.js";
import type * as lib_device_auth from "../lib/device_auth.js";
import type * as lib_errors from "../lib/errors.js";
import type * as lib_fields from "../lib/fields.js";
import type * as lib_guards from "../lib/guards.js";
import type * as lib_idempotency from "../lib/idempotency.js";
import type * as lib_index_plan from "../lib/index_plan.js";
import type * as lib_money from "../lib/money.js";
import type * as lib_resources from "../lib/resources.js";
import type * as lib_result from "../lib/result.js";
import type * as lib_token from "../lib/token.js";
import type * as lib_validate from "../lib/validate.js";
import type * as production_ops from "../production_ops.js";
import type * as reports_ops from "../reports_ops.js";
import type * as sales_ops from "../sales_ops.js";
import type * as seed from "../seed.js";
import type * as seed_node from "../seed_node.js";
import type * as special_routes from "../special_routes.js";
import type * as telemetry_ops from "../telemetry_ops.js";
import type * as tmpRemoveQaCycle18 from "../tmpRemoveQaCycle18.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  admin_node: typeof admin_node;
  admin_ops: typeof admin_ops;
  auth: typeof auth;
  auth_node: typeof auth_node;
  cycles_ops: typeof cycles_ops;
  data: typeof data;
  finance_ops: typeof finance_ops;
  gateway: typeof gateway;
  http: typeof http;
  inventory_ops: typeof inventory_ops;
  "lib/aggregate": typeof lib_aggregate;
  "lib/allocation": typeof lib_allocation;
  "lib/audit": typeof lib_audit;
  "lib/constants": typeof lib_constants;
  "lib/cost_engine": typeof lib_cost_engine;
  "lib/crud": typeof lib_crud;
  "lib/crypto": typeof lib_crypto;
  "lib/db": typeof lib_db;
  "lib/device_auth": typeof lib_device_auth;
  "lib/errors": typeof lib_errors;
  "lib/fields": typeof lib_fields;
  "lib/guards": typeof lib_guards;
  "lib/idempotency": typeof lib_idempotency;
  "lib/index_plan": typeof lib_index_plan;
  "lib/money": typeof lib_money;
  "lib/resources": typeof lib_resources;
  "lib/result": typeof lib_result;
  "lib/token": typeof lib_token;
  "lib/validate": typeof lib_validate;
  production_ops: typeof production_ops;
  reports_ops: typeof reports_ops;
  sales_ops: typeof sales_ops;
  seed: typeof seed;
  seed_node: typeof seed_node;
  special_routes: typeof special_routes;
  telemetry_ops: typeof telemetry_ops;
  tmpRemoveQaCycle18: typeof tmpRemoveQaCycle18;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
