import type { APIRequestContext } from '@playwright/test';
import { expect, test } from './fixtures/auth';

const API_URL = process.env.PLAYWRIGHT_API_URL ?? 'http://localhost:3101';
const WEB_ORIGIN = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3100';

interface TestUser {
  email: string;
  password: string;
  name: string;
}

async function registerUser(request: APIRequestContext): Promise<TestUser> {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
  const user = {
    email: `acceptance-${stamp}@test.local`,
    password: 'TestPassword!123',
    name: `Acceptance ${stamp}`,
  };
  const response = await request.post(`${API_URL}/api/auth/sign-up/email`, {
    headers: { Origin: WEB_ORIGIN },
    data: user,
  });

  if (!response.ok()) {
    throw new Error(`sign-up failed: ${response.status()} ${await response.text()}`);
  }

  return user;
}

test('CP01: credenciales válidas crean sesión y permiten acceder al workspace', async ({
  page,
  request,
}) => {
  const user = await registerUser(request);
  const headers = { Origin: WEB_ORIGIN };
  const createOrgResponse = await request.post(`${API_URL}/api/auth/organization/create`, {
    headers,
    data: {
      name: `Acceptance workspace ${Date.now()}`,
      slug: `acceptance-${Date.now()}`,
    },
  });

  if (!createOrgResponse.ok()) {
    throw new Error(
      `create org failed: ${createOrgResponse.status()} ${await createOrgResponse.text()}`,
    );
  }

  const orgBody = (await createOrgResponse.json()) as {
    id?: string;
    data?: { id?: string };
  };
  const organizationId = orgBody.id ?? orgBody.data?.id;
  expect(organizationId).toBeTruthy();

  const activateResponse = await request.post(`${API_URL}/api/auth/organization/set-active`, {
    headers,
    data: { organizationId },
  });
  expect(activateResponse.ok()).toBe(true);

  await page.goto('/sign-in');
  await page.locator('input[name="email"]').fill(user.email);
  await page.locator('input[name="password"]').fill(user.password);
  await page.getByRole('button', { name: 'Ingresar' }).click();

  await expect(page).toHaveURL(/\/dashboard(?:\/|$)/);

  const sessionResponse = await page.request.get(`${API_URL}/api/auth/get-session`);
  expect(sessionResponse.ok()).toBe(true);
  const session = (await sessionResponse.json()) as {
    user?: { email?: string };
    session?: { activeOrganizationId?: string | null };
  };
  expect(session.user?.email).toBe(user.email);
  expect(session.session?.activeOrganizationId).toBe(organizationId);
});

test('CP02: credenciales incorrectas no crean una sesión', async ({ page, request }) => {
  const user = await registerUser(request);

  await page.goto('/sign-in');
  await page.locator('input[name="email"]').fill(user.email);
  await page.locator('input[name="password"]').fill('WrongPassword!123');
  await page.getByRole('button', { name: 'Ingresar' }).click();

  await expect(page).toHaveURL(/\/sign-in/);
  await expect(page.locator('[data-sonner-toast]')).toBeVisible();

  const sessionResponse = await page.request.get(`${API_URL}/api/auth/get-session`);
  expect(sessionResponse.ok()).toBe(true);
  expect(await sessionResponse.json()).toBeNull();
});

test('CP03: API rechaza recursos protegidos sin autenticación con 401', async ({ request }) => {
  const response = await request.get(`${API_URL}/api/properties`);

  expect(response.status()).toBe(401);
  expect(await response.json()).toEqual({ error: 'unauthenticated' });
});

test('CP05: datos obligatorios inválidos impiden registrar un alojamiento', async ({
  page,
  workspace,
}) => {
  expect(workspace.orgId).toBeTruthy();
  let propertySubmissionSent = false;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/properties') {
      propertySubmissionSent = true;
    }
  });

  await page.goto('/dashboard/properties/new');
  await page.getByLabel('Nombre del alojamiento').fill('A');
  await page.getByRole('button', { name: 'Crear propiedad' }).click();

  await expect(page.getByText('Mínimo 2 caracteres').first()).toBeVisible();
  await expect(page).toHaveURL(/\/dashboard\/properties\/new/);
  expect(propertySubmissionSent).toBe(false);
});
