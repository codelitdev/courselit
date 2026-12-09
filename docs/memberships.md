# Memberships, Invoices, and Payment Lifecycle Documentation

## Introduction

This document provides a comprehensive overview of the payment lifecycle for memberships, including **one-time payments**, **subscriptions**, **EMIs**, and **free plans**. The system leverages payment gateways (e.g., Stripe, Razorpay) to handle transactions, with membership statuses and invoices updated dynamically via webhooks.

## Core Components

### 1. **Memberships**

- **Purpose**: Grants users access to entities such as courses or communities.
- **Key Attributes**:
    - **Status**: `ACTIVE`, `PAYMENT_FAILED`, `EXPIRED`, `PENDING`, `REJECTED`, or `PAUSED`.
    - **Subscription ID**: For recurring plans (subscriptions/EMIs), stores the payment gateway’s identifier.
    - **Entity**: The resource (e.g., course ID) the user is accessing.
    - **Payment Plan**: Links to the selected plan (free, one-time, subscription, or EMI).

### 2. **Invoices**

- **Purpose**: Records individual payment transactions.
- **Key Attributes**:
    - **Status**: `PAID` (successful) or `PENDING` (failed/retry).
    - **Payment Processor**: The gateway used (e.g., Stripe).
    - **Linked Membership**: Associates the invoice with a membership.

### 3. **Payment Plans**

- **Purpose**: Represents a payment type. Never deleted—only archived to preserve history.
- **Types**:
    - **Free**: No cost; membership activates immediately or requires approval.
    - **One-Time**: Single payment for lifetime access.
    - **Subscription**: Recurring payments (monthly/yearly) until canceled.
    - **EMI**: A subscription with a fixed number of installments (e.g., 6 payments), automatically canceled after completion.

## Payment Lifecycle

### 1. **Payment Initiation**

- **User Action**: Selects a plan (free, one-time, subscription, or EMI).
- **Membership Creation**:
    - **Free plan**
        - A membership is created with `ACTIVE` status.
    - **Paid plan**
        - A membership is found or created with `PENDING` status.
        - An invoice is generated with the status `PENDING`.
- **Checkout Session**:
    - For paid plans, the payment gateway creates a session ID.
    - The session ID is returned to the user’s browser.
    - The user’s browser is redirected to complete payment.

### 2. **Payment Confirmation (Webhooks)**

- The payment gateway sends appropriate events.
- The webhook checks for the relevant event type (one-time or recurring).
- Metadata is retrieved from the webhook event data.
- The membership is identified using the metadata.
- **For one-time payments**:
    - The invoice record is retrieved from the database and updated to `PAID`.
    - The membership status becomes `ACTIVE`.
- **For subscriptions/EMIs**:
    - If it’s the first payment, the invoice is updated to `PAID`. For subsequent payments, a new `PAID` invoice is created.
    - The membership remains or transitions to `ACTIVE`.
    - **EMI-specific check**: If the number of `PAID` invoices matches the payment plan’s installments, the subscription is automatically canceled. The membership remains `ACTIVE`.

### 3. **Checkout Items and Order Bumps**

- Every checkout attempt records its items in `checkout_items`: one `main` item (the plan being bought) and, when the learner ticked the plan's order bump, one `add_on` item. See [order-bump-at-checkout.md](./order-bump-at-checkout.md).
- The attempt keeps describing the main item (`productId`/`communityId`, `planId`, `membershipId`); its `amountMinor` is the total charged for all items. The main item's `membership_id` is null because its membership stays on the attempt; the add-on item's `membership_id` points to the add-on's membership.
- **At start**: the add-on gets its own `PENDING` product membership (`paymentPlanId` = the add-on's one-time plan, `isIncludedInPlan = false`), staged next to the main one. If the gateway refuses the checkout, it is put back the way it was.
- **On payment**: every item's membership becomes `ACTIVE` in the same transaction, on the product path, the community path and both free paths.
- **Payment failed or cancelled**: the add-on membership becomes `PAYMENT_FAILED`, like the main one.
- **Full refund or dispute**: every item's membership becomes `EXPIRED`. This also covers refunds CourseLit starts for the whole payment, such as rejecting or removing a paid community member.
- **Partial refund**: every membership stays `ACTIVE`. Reports split the refund across items by their share of the payment.
- To take back only the add-on, the creator refunds its amount in the gateway dashboard and removes access to the add-on product.

## Diagrams

### Payment flow

```mermaid
sequenceDiagram
    participant User
    participant Backend
    participant PaymentGateway

    User->>Backend: Select payment plan (e.g., subscription)
    Backend->>Backend: Create Membership (PENDING), Invoice (PENDING)
    Backend->>PaymentGateway: Create checkout session
    PaymentGateway-->>User: Redirect to payment page
    User->>PaymentGateway: Complete payment
    PaymentGateway-->>Backend: Send payment success webhook
    Backend->>Backend: Update Invoice (PAID), Membership (ACTIVE)
    Backend->>User: Grant access to resource
```

## Membership flow

```mermaid
graph TD
    A[User Joins Community] --> B{Payment Plan Type}
    B -->|FREE| C{Auto Accept Members?}
    B -->|PAID| D[Payment Processing]

    C -->|Yes| E[Activate Membership: ACTIVE]
    C -->|No| F[Activate Membership: PENDING]

    D --> G[Payment Success<br/>Webhook]
    G --> E

    E --> M[Membership active]
    F --> J{Memberhips approved}

    J --> |Yes| M
    J --> |No| Y

    I -->|Yes| Q[Add memberships for included products, Generate notifications, Run triggers]
    I -->|No| O[No Course Access]
    M --> I{Plan has included products?}

    O --> X[End]
    Q --> X

    Y[Admin Rejects Member] --> Z[Delete existing included membership]
    Z --> X
```
