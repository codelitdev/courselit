"use client";

import type { ContactFilterDefinition } from "@sendlit/email-blocks";
import { useEffect, useMemo, useState } from "react";
import {
  buildContactFilterDefinitions,
  type FilterProductOption,
} from "./contact-filters";
import { loadFilterProducts } from "./filter-products";
import { hasSchoolPermission, type SchoolWithPermissions } from "./school-permissions";

/**
 * The filters the contact filter builder offers for a school, with its
 * products as the options of the product filter. The other filters work
 * without the products, so that list stays empty when they fail to load or the
 * viewer may not see them.
 */
export function useContactFilterDefinitions(
  school: (SchoolWithPermissions & { id: string }) | null,
): ContactFilterDefinition[] {
  const [products, setProducts] = useState<FilterProductOption[]>([]);
  const schoolId = hasSchoolPermission(school, "products:read") ? school?.id : undefined;

  useEffect(() => {
    if (!schoolId) return;
    let active = true;
    loadFilterProducts(schoolId)
      .then((loaded) => {
        if (active) setProducts(loaded);
      })
      .catch(() => {
        if (active) setProducts([]);
      });
    return () => {
      active = false;
    };
  }, [schoolId]);

  return useMemo(() => buildContactFilterDefinitions(products), [products]);
}
