import { createPlatformError } from "@codelitdev/platform";
import {
  createProductBodySchema,
  updateProductBodySchema,
} from "@courselit/api-contract";
import { z } from "zod";
import { getProduct } from "../catalog.js";
import {
  createProduct,
  deleteProduct,
  listProducts,
  updateProduct,
} from "../products.js";
import type { McpToolModule } from "./context.js";

export const productTools: McpToolModule = (deps) => [
  {
    name: "list_products",
    description:
      "List products for the selected school, most recently updated first. Each call returns up to limit products; when nextCursor is not null there are more, so call again with it as cursor.",
    risk: "read",
    inputSchema: z.object({
      cursor: z.string().max(500).optional(),
      limit: z.number().int().min(1).max(50).default(25),
      kind: z.enum(["course", "download"]).optional(),
    }),
    async handler({ context, args }) {
      const result = await listProducts(
        deps.db,
        context,
        context.publicSchoolId,
        args as { cursor?: string; limit: number; kind?: "course" | "download" },
      );
      if (!result.ok) return { error: result.error };
      return { items: result.value, nextCursor: result.nextCursor };
    },
  },
  {
    name: "get_product",
    description: "Read a product and the lesson content the caller may see",
    risk: "read",
    inputSchema: z.object({ productId: z.string() }),
    async handler({ context, args }) {
      if (!context.permissions.has("products:read")) {
        return { error: createPlatformError("forbidden") };
      }
      const parsed = args as { productId: string };
      const result = await getProduct(
        deps.db,
        { schoolId: context.tenantId!, publicId: context.publicSchoolId },
        parsed.productId,
        { kind: "admin" },
      );
      if (!result.ok) return { error: result.error };
      return result.value;
    },
  },
  {
    name: "create_product",
    description: "Create a product",
    risk: "write",
    inputSchema: createProductBodySchema,
    async handler({ context, args }) {
      const parsed = args as {
        kind: "course" | "download";
        title: string;
        slug?: string;
        description: string;
        leadMagnet?: boolean;
      };
      const result = await createProduct(
        deps.db,
        context,
        context.publicSchoolId,
        parsed,
        deps.clock,
      );
      if (!result.ok) return { error: result.error };
      return result.value;
    },
  },
  {
    name: "update_product",
    description: "Update a product",
    risk: "write",
    inputSchema: updateProductBodySchema.extend({
      productId: z.string(),
    }),
    async handler({ context, args }) {
      const parsed = args as {
        productId: string;
        status?: "draft" | "published";
        slug?: string;
        title?: string;
        description?: string;
      };
      const result = await updateProduct(
        deps.db,
        context,
        context.publicSchoolId,
        parsed.productId,
        parsed,
        deps.clock,
        deps.paymentProvider,
      );
      if (!result.ok) return { error: result.error };
      return result.value;
    },
  },
  {
    name: "delete_product",
    description: "Delete a product",
    risk: "destructive",
    inputSchema: z.object({
      productId: z.string(),
      confirm: z.boolean().optional(),
    }),
    async handler({ context, args }) {
      const parsed = args as { productId: string };
      const result = await deleteProduct(
        deps.db,
        context,
        deps.mediaLit,
        parsed.productId,
        deps.clock,
      );
      if (!result.ok) return { error: result.error };
      return result.value;
    },
  },
];
