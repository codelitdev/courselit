-- Trials that start without a card aren't offered while learners have no way to
-- add one (#1372). Plans saved with that option keep their trial and ask for a card.
UPDATE "storefront_plans" SET "trial_requires_payment_method" = true WHERE "trial_requires_payment_method" = false;
