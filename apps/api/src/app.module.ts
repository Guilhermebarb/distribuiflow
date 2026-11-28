import { Controller, Get, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { CommonModule } from './common/audit.service';
import { Public } from './common/context';
import { AllExceptionsFilter } from './common/exception.filter';
import { PrismaModule, TenantContextInterceptor, PrismaService } from './prisma/prisma.service';
import { AuthController } from './modules/auth/auth.controller';
import { AuthGuard } from './modules/auth/auth.guard';
import { AuthService } from './modules/auth/auth.service';
import { MailService } from './modules/auth/mail.service';
import { CashController } from './modules/cash/cash.controller';
import { CashService } from './modules/cash/cash.service';
import { CustomersController, SuppliersController } from './modules/catalog/partners.controller';
import { PricingService } from './modules/catalog/pricing.service';
import { CategoriesController, PriceListsController, ProductsController } from './modules/catalog/products.controller';
import { FinanceController } from './modules/finance/finance.controller';
import { FinanceService } from './modules/finance/finance.service';
import { FiscalController } from './modules/fiscal/fiscal.controller';
import { AsaasIntegrationController, PaymentsController, WebhooksController } from './modules/payments/payments.controller';
import { AsaasService } from './modules/payments/asaas.service';
import { FocusCompaniesService } from './modules/fiscal/focus-companies';
import { BillingController, PlatformBillingController, PlatformBillingWebhookController, PublicPlansController } from './modules/billing/billing.controller';
import { ReferralsController, ReferralsService } from './modules/billing/referrals';
import { BillingService } from './modules/billing/billing.service';
import { MonitorService } from './modules/platform/monitor.service';
import { RequestMetricsService } from './modules/platform/request-metrics.service';
import { SiteEventsController, SiteMetricsService } from './modules/platform/site-metrics.service';
import { NpsController, NpsService } from './modules/platform/nps';
import { SecurityMonitorService } from './modules/platform/security-monitor';
import { FilesController, FilesService } from './modules/files/files';
import { WarehousesController } from './modules/stock/warehouses.controller';
import { CollectionController, CollectionService } from './modules/finance/collection';
import { DeliveriesController, DeliveriesService } from './modules/orders/deliveries';
import { FieldSalesController, FieldSalesService } from './modules/orders/field';
import { AccountingController, AccountingService } from './modules/fiscal/accounting';
import { DeliveryZonesController, DeliveryZonesService } from './modules/orders/delivery-zones';
import { KitsService, PromotionsController, PromotionsService } from './modules/catalog/promotions';
import { CommissionsController, CommissionsService } from './modules/finance/commissions';
import { LoyaltyController, LoyaltyService } from './modules/finance/loyalty';
import { LabelsController, LabelsService } from './modules/catalog/labels';
import { InventoryCountController, InventoryCountService } from './modules/stock/inventory-count';
import { TabsController, TabsService } from './modules/sales/tabs';
import { ReceivedInvoicesController, ReceivedInvoicesService } from './modules/purchases/received-invoices';
import { AssetsController, AssetsService } from './modules/returnables/assets';
import { ContainersController, ContainersService } from './modules/returnables/containers';
import { RepurchaseController, RepurchaseService } from './modules/returnables/repurchase';
import { MigrationController, MigrationService } from './modules/tenancy/migration';
import { AutomationsController, AutomationsService, OnboardingController, OnboardingService } from './modules/automations/automations';
import { LifecycleService } from './modules/automations/lifecycle';
import { SampleDataController, SampleDataService } from './modules/automations/sample-data';
import { PaymentsService, PIX_PROVIDER } from './modules/payments/payments.service';
import { pixProviderFactory } from './modules/payments/pix.provider';
import { LookupController } from './modules/integrations/lookup.controller';
import { LookupService } from './modules/integrations/lookup.service';
import { BarcodeInfoService } from './modules/catalog/barcode-info';
import { ApiKeysController, ApiKeysService, OutboundWebhooksController, PlatformApiAccessController, WebhooksService } from './modules/integrations/open-api';
import { ReconciliationController } from './modules/integrations/reconciliation.controller';
import { ReconciliationService } from './modules/integrations/reconciliation.service';
import { WhatsappController, WhatsappIntegrationController, WhatsappService, WhatsappWebhookController } from './modules/integrations/whatsapp';
import { IfoodIntegrationController, IfoodPlatformController, IfoodService, IfoodWebhookController } from './modules/integrations/ifood';
import { CardTerminalController, MercadoPagoIntegrationController, MercadoPagoOAuthController, MercadoPagoPlatformController, MercadoPagoService, MercadoPagoWebhookController } from './modules/payments/mercadopago';
import { OrdersController, PublicStoreController } from './modules/orders/orders.controller';
import { OrdersService } from './modules/orders/orders.service';
import { PlatformController } from './modules/platform/platform.controller';
import { PurchasesController } from './modules/purchases/purchases.controller';
import { PurchaseSuggestionsController } from './modules/purchases/suggestions';
import { DashboardController, ReportsController } from './modules/reports/reports.controller';
import { ReportsService } from './modules/reports/reports.service';
import { SalesController } from './modules/sales/sales.controller';
import { SalesService } from './modules/sales/sales.service';
import { StockController } from './modules/stock/stock.controller';
import { StockService } from './modules/stock/stock.service';
import { PlanService } from './modules/tenancy/plan.service';
import { ProvisioningService } from './modules/tenancy/provisioning.service';
import { SettingsController } from './modules/tenancy/settings.controller';
import { RolesController, UsersController } from './modules/tenancy/users.controller';

@Controller('health')
class HealthController {
  constructor(private readonly prisma: PrismaService) {}
  @Public()
  @Get()
  async health() {
    await this.prisma.$queryRaw`SELECT 1`;
    return { status: 'ok', time: new Date().toISOString() };
  }
}

@Module({
  imports: [
    PrismaModule,
    CommonModule,
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: Number(process.env.RATE_LIMIT_PER_MIN ?? 300) }],
      // Desligável apenas para a suíte automatizada (NUNCA em produção).
      skipIf: () => process.env.THROTTLE_DISABLED === 'true' && process.env.NODE_ENV === 'test',
    }),
  ],
  controllers: [
    HealthController, AuthController, UsersController, RolesController, SettingsController,
    ApiKeysController, OutboundWebhooksController, PlatformApiAccessController, ProductsController, CategoriesController, PriceListsController, CustomersController, SuppliersController,
    StockController, PurchasesController, PurchaseSuggestionsController, CashController, SalesController, PaymentsController, WebhooksController,
    FinanceController, ReportsController, DashboardController, FiscalController, PlatformController,
    LookupController, ReconciliationController, OrdersController, PublicStoreController, AsaasIntegrationController, BillingController, PlatformBillingController, PlatformBillingWebhookController, PublicPlansController, SiteEventsController, ReferralsController, NpsController, FilesController, OnboardingController, SampleDataController, AutomationsController, WarehousesController, CollectionController, DeliveriesController, FieldSalesController, AccountingController, DeliveryZonesController, PromotionsController, CommissionsController, LoyaltyController, ContainersController, RepurchaseController, MigrationController, AssetsController, LabelsController, InventoryCountController, TabsController, ReceivedInvoicesController,
    WhatsappIntegrationController, WhatsappController, WhatsappWebhookController, MercadoPagoIntegrationController, MercadoPagoOAuthController, MercadoPagoPlatformController, CardTerminalController, MercadoPagoWebhookController, IfoodIntegrationController, IfoodPlatformController, IfoodWebhookController,
  ],
  providers: [
    AuthService, MailService, ProvisioningService, PlanService, StockService, PricingService, FinanceService,
    CashService, SalesService, PaymentsService, ReportsService, LookupService, BarcodeInfoService, ApiKeysService, WebhooksService, ReconciliationService, OrdersService, AsaasService, FocusCompaniesService, BillingService, ReferralsService, MonitorService, RequestMetricsService, SiteMetricsService, NpsService, SecurityMonitorService, FilesService, OnboardingService, AutomationsService, LifecycleService, SampleDataService,
    WhatsappService, MercadoPagoService, IfoodService, CollectionService, DeliveriesService, FieldSalesService, AccountingService, DeliveryZonesService, PromotionsService, KitsService, CommissionsService, LoyaltyService, ContainersService, RepurchaseService, MigrationService, AssetsService, LabelsService, InventoryCountService, TabsService, ReceivedInvoicesService,
    { provide: PIX_PROVIDER, useFactory: pixProviderFactory },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
  ],
})
export class AppModule {}
