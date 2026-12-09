# خطة التنفيذ المرحلية (Phase 1 — Stage 1): مساحتي (`My Space`)
**النطاق المحدد للإصدار الأول:** `☀️ My Day (يومي)` · `🗂️ Workspace (مساحة العمل)` · `✍️ Approvals (الاعتمادات)`  
**المستودع المستهدف:** `cpmp` (متوافق بالكامل مع أقسام المعمارية الحالية والملفات الفعلية للمشروع)

## وصف الهدف (Goal Description)

تحويل صفحة **الأنشطة (`Activity` — `/tasks`)** البسيطة في [tasks.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/pages/tasks.tsx) — والمحصورة حالياً بدور `super_admin` في [app-sidebar.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/components/app-sidebar.tsx#L111-L113) — إلى إصدار تشغيلي أول رشيق ومتكامل من **مساحتي (`My Space`)** متاح لجميع المستخدمين حسب صلاحياتهم وأقسامهم الفعلية في المنصة، ويركّز حصرياً على **ثلاث ركائز يومية عالية القيمة** دون تشتيت الواجهة:

1. **`☀️ يومي (My Day)`**: لوحة التركيز الصباحي لما يجب إنجازه اليوم (المتأخرات، مهل الـ SLA المنتهية اليوم، فحوصات الموقع ومعاينات تسليم الوحدات والتوريدات المجدولة اليوم، الاعتمادات العاجلة، والمهام المثبّتة يدوياً `Pinned to My Day`).
2. **`🗂️ مساحة العمل (Workspace)`**: مركز موحد يجمع المهام الشخصية ومهام المشاريع والسجلات الهندسية والتجارية والتشغيلية الحية عبر أقسام `cpmp` (`WIR`, `MIR`, `MAR`, `SSR`, `DSR`, `SD`, `ASD`, `RFI`, `NCR`, `SI`, `Snags`, `Progress IPC`, `Subcontractor IPC / VO / Chargeback`, `RFQ / PO / Discrepancy`, `Warehouse Issue`, `Bill Request / Payment Order / Fine`, `Permits`, `Unit Handover`, `Project Invitations`) ضمن نموذج موحد (`UnifiedWorkItem`) **بدون إنشاء سجلات مكررة**، مع التبديل الفوري بين **عرض القائمة (`List`)** و**لوحة كانبان (`Kanban` — 7 أعمدة)** و**الحاويات (`Planner Buckets`)**.
3. **`✍️ الاعتمادات (Approvals)`**: مكتب قرارات موحد بنظام اللوحة المقسّمة (`Split-Pane Decision Desk`) لعرض كافة المعاملات بانتظار قرار المستخدم عبر مصفوفة سير العمل الفعلية (`project_workflow_assignments` وصلاحيات الأقسام)، مع حماية فصل المهام (`Separation of Duties`)، التفويض المراقَب (`Delegate / Assign Reviewer`)، وشارات الاعتماد والتوقيع الرقمي الموثّق (`SHA-256 Signature Attestation`) اعتماداً على توقيع المستخدم المحفوظ في `users.signature`.

---

## نقاط تتطلب مراجعة واعتماد المستخدم (User Review Required)

> [!IMPORTANT]
> **تحديد صارم لنطاق المرحلة 1 — الإصدار الأول (تجنّب التضخم)**: لضمان إطلاق سريع ومستقر، يقتصر هذا الإصدار على **4 جداول جانبية خفيفة فقط** (`work_buckets`, `work_item_overlays`, `work_delegations`, `approval_attestations`) وتحديث متوافق مع السابق لجدول `tasks` ومخططاته (`insertTaskSchema` / `updateTaskSchema`). أما مزايا *غرفة العمليات (`War Room & 5-Party BIC`)*، *استثناءات الإدارة العليا*، *مصفوفة عبء العمل والاجتماع الصباحي*، *التقويم/أوتلوك*، و*سجل الإشعارات التعاقدية والمطالبات والمخاطر* فستُرحّل نظيفاً إلى **الإصدار المرحلي الثاني (Stage 2)**.

لفرض الحوكمة الهندسية والمالية المتوافقة مع أقسام المشروع الحالي، ستتبع حركة البطاقات والاعتمادات الضوابط التالية:

> [!WARNING]
> **حماية المسارات الهندسية والمالية وفصل المهام (`SoD`)**: المهام الشخصية والعامة (`tasks`) تقبل السحب والإفلات المباشر بين أعمدة كانبان والإكمال الفوري (مع استمرار مزامنة خطوات الرخص عبر `permitsService.applyTaskStatus`). أما السجلات المحكومة بنظام سير العمل (مثل طلبات المشروع `WIR/MIR/SD`، مستخلصات المالك `Progress IPC`، مستخلصات وأوامر تغيير مقاولي الباطن `SC/VO/CB`، أوامر الدفع `PAY`، أوامر الشراء `PO`، وسندات صرف المستودع `Material Issues`) فلا تتجاوز أبداً شروطها النظامية عند السحب؛ بل تفتح **درج الفحص والاعتماد الجانبي (`Quick-Inspect & Gate Drawer`)** للتحقق من الصلاحيات ومنع اعتماد الشخص لمستخلص أو أمر دفع أعدّه بنفسه (`createdBy !== approver` و`submittedBy !== approver`).

كما يتضمن هذا الإصدار فتح الوصول في القائمة الجانبية وعزل المهام الشخصية وحماية خصوصية الأقسام:

> [!CAUTION]
> **فتح مساحتي لجميع الأدوار وعزل المهام حسب المستخدم والمنظمة**: سيتم استبدال عنصر `activity` في [app-sidebar.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/components/app-sidebar.tsx#L51-L55) بعنصر `my_space` وإزالة قيد `isSuperAdmin` عنه (مع إبقاء `budget` و`audit_log` محصورين بـ `isSuperAdmin` كما هو حالياً)، وتفعيل المسارين `/my-space` و`/tasks` معاً، وجعل حقل `tasks.projectId` قابلاً للقيمة الفارغة (`nullable`) وإضافة `tasks.organizationId` في كل من [shared/schema.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/schema.ts#L67-L80) و[server/storage.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/storage.ts#L795-L805) و[server/routes.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/routes.ts#L1905-L1993) بحيث:
> - تكون المهام الشخصية (`type = 'personal'`) معزولة وخاصة بمنشئها بالكامل،
> - وتكون جميع مهام المشاريع في جدول `tasks` **معزولة تماماً داخل منظمة المنشئ فقط** (`organizationId === userOrgId`) رؤيةً وإسناداً (بينما تبقى المراسلات بين الشركات عبر النماذج الرسمية `WIR/NCR/SI/Snags/Permits`)،
> - مع حجب البيانات المالية والمدفوعات عن حسابات الاستشاري (`organizationSectorType === 'Consultant'`) وحصر سجلات تسليم الوحدات بمن يجتاز `HandoverPermissions.canAccessSection`.

---

## القرارات التصميمية المعتمدة (Approved Design Decisions)

تم حسم كافة القرارات التصميمية للإصدار الأول (`Stage 1`) على النحو التالي:

1. **التوجيه الذكي للوجهة الافتراضية (`Smart Default Landing`)**:
   - عند فتح `مساحتي` (بدون معلمة `?tab=...` صريحة في الرابط)، يوجّه النظام المستخدم تلقائياً إلى تبويب **`✍️ الاعتمادات (Approvals)`** إذا وُجدت لديه اعتمادات عاجلة أو متأخرة بانتظار قراره، وإلا يفتح على **`☀️ يومي (My Day)`**، مع دعم الروابط المباشرة (`?tab=my-day | workspace | approvals`).
2. **نطاق الاعتماد المباشر (`Inline Quick Approve`)**:
   - **اعتماد/إعادة مباشرة دون مغادرة لوحة `Approvals`**: كافة المعاملات المالية والتجارية والإدارية (`PO`, `PAY`, `BR`, `Fines`, `SC / VO / CB`, `Progress IPC`, `Warehouse Material Issues`, `Permit Steps`, `Project Invitations`) **بالإضافة إلى** انتقال مراحل الطلبات المكتبية البسيطة التي لا تتطلب قوائم فحص ميدانية (`SD`, `ASD`, `DSR`, `RFI`, `NCR`, `SI` عبر انتقالات `workflow_transitions` المعتمدة في `/api/requests/:id/move`).
   - **معاينة سريعة + انتقال للنموذج الكامل (`/requests/:requestId`)**: طلبات الفحص الموقعي وفحص المواد والموردين (`WIR`, `MIR`, `MAR`, `SSR`) لضمان استيفاء قوائم الفحص (`revision_checklist_responses`) وأكواد مراجعة الاستشاري (`A–E`).
3. **إلزامية التوقيع الشخصي (`Mandatory Saved Signature`)**:
   - يُشترط على **جميع المعتمدين** وجود صورة توقيع محفوظة في ملفهم الشخصي (`users.signature`) قبل تنفيذ أي قرار اعتماد من مكتب الاعتمادات (`Approvals`). في حال عدم رفع التوقيع بعد، يُقفل زر تنفيذ الاعتماد مع تنبيه واضح ونافذة/زر فوري لرفع صورة التوقيع وحفظها في الملف الشخصي، وتُوثّق كل عملية اعتماد ببصمة `SHA-256` في جدول `approval_attestations`.
4. **حوكمة المراجعة الفنية مقابل التفويض بالتنفيذ (`Reviewer vs Execution Delegation`)**:
   - **`تعيين مراجع فني (Assign Reviewer)`**: متاح لأي معتمد مخوّل على السجل لإحالته لزميل في نفس المنظمة لإبداء الرأي الفني دون نقل صلاحية التوقيع النهائي.
   - **`تفويض التنفيذ والتوقيع بالإنابة (Delegate Execution)`**: محصور بمديري المشاريع (`isProjectManagerPosition`) ومديري المنظمات/النظام (`super_admin`, `developer_admin`, `org_admin`) داخل نفس المنظمة فقط، مع فحص `SoD` و**منع التفويض الفرعي** (`لا يملك المفوَّض إعادة تفويض السجل لطرف ثالث`).
5. **الترحيل الذكي لمثبّتات `☀️ يومي` (`Smart Rollover for Pinned Items`)**:
   - تبقى العناصر المثبّتة غير المنجزة في `☀️ يومي` تلقائياً في صباح اليوم التالي مع شارة **`مُرحّلة`** (عندما يكون `pinnedToday = true` و`pinnedTodayDate < today`) وزر بنقرة واحدة **`إلغاء تثبيت المرحّلات القديمة`**.
6. **عزل تام لمهام جدول `tasks` داخل المنظمة (`Strict Intra-Organization Task Isolation`)**:
   - تقتصر رؤية وإسناد مهام المشاريع في جدول `tasks` على أعضاء نفس المنظمة (`tasks.organizationId === userOrgId`) حصراً، ولا تُشارك عبر جدول `tasks` بين المطور والمقاول والاستشاري (تبقى المراسلات العابرة للشركات محصورة في النماذج التعاقدية الرسمية).

---

## خريطة التوافق والربط مع أقسام المشروع الحالي (`CPMP Modules Mapping`)

يوضّح الجدول التالي كيفية ارتباط `مساحتي` بكل قسم موجود فعلياً في `cpmp` دون تكرار البيانات أو كسر صلاحيات الأقسام:

| القسم في `cpmp` | الجداول الفعلية في [shared/schema.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/schema.ts) | مرجع الصلاحيات وسير العمل الفعلي | مسار الانتقال في [App.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/App.tsx) | الظهور في `My Space` |
| :--- | :--- | :--- | :--- | :--- |
| **المهام والأنشطة** | `tasks` (تُرقّى لدعم `projectId: null` و`organizationId` والحالات الـ 7) | عزل تام لـ `personal` لمنشئها؛ وعزل تام لمهام المشاريع داخل نفس المنظمة (`organizationId === userOrgId`) | `/my-space` و`/tasks` | `My Day` + `Workspace` (قائمة / كانبان / حاويات) |
| **طلبات المشاريع الهندسية** (`WIR`, `MIR`, `MAR`, `SSR`, `DSR`, `SD`, `ASD`, `RFI`, `NCR`, `SI`) | `requests`, `request_revisions`, `request_purposes`, `workflow_steps` | `requestVisibilityClauses` + `memberIsNotifiedAtStep` + `project_workflow_assignments` (`requests`) | `/requests/:requestId` و`/projects/:projectId/requests?tab=...` | فحوصات `scheduled_date` اليوم في `My Day` + المتابعة في `Workspace` + المراجعة في `Approvals` |
| **قوائم الملاحظات (`Snag List`)** | `snag_lists`, `snag_items` | `ProjectPermissions.canView` + `project_workflow_assignments` (`snag_list: snag_create \| snag_close`) | `/projects/:projectId/snag-list` | الملاحظات المفتوحة/المتأخرة في `My Day` و`Workspace` |
| **مصفوفة الإنجاز ومستخلصات المالك** | `progress_payment_certificates` | `ProgressMatrixPermissions` (`canApproveCertificate` للاستشاري، `canMarkPaid` للمالك) | `/projects/:projectId/progress-matrix` | اعتماد المستخلص المرفوع (`submitted`) في `Approvals` ومتابعته في `Workspace` |
| **مقاولو الباطن (`IPC / VO / Chargebacks`)** | `subcontractor_contracts`, `subcontractor_contract_boq_items`, `payment_subcontractor_certificates`, `payment_chargebacks` | [shared/subcontractor-workflow.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/subcontractor-workflow.ts) (`sub_vo_approve`, `sub_cert_approve`, `sub_cert_payment`, `sub_settlement_chargeback`) + فحص `SoD` + حجب عن `Consultant` | `/projects/:projectId/subcontractors` و`/payments/certificates/:id` | اعتماد `SC-XXXX` و`VO` و`CB-XXXX` في `Approvals` + متابعة الصرف في `Workspace` |
| **المدفوعات والمالية** | `payment_bill_requests`, `payment_orders`, `payment_fines` | [shared/payments-workflow.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/payments-workflow.ts) (`pay_bill_submit`, `pay_bill_receive`, `pay_order_approve`, `pay_order_pay`) + `ACCOUNTANT_TITLES` + فحص `SoD` + حجب عن `Consultant` | `/payments` | اعتماد `PAY-XXXX` ومطابقة `BR-XXXX` وإعفاء الغرامات في `Approvals` + المهل المالية في `My Day` |
| **المشتريات والتوريدات** | `rfqs`, `quotations`, `purchase_orders`, `deliveries` | `project_workflow_assignments` (`purchase_orders: rfq_award \| po_approve`) + حجب الأسعار عن غير المخوّلين | `/projects/:projectId/rfqs/:rfqId`، `/projects/:projectId/purchase-orders/:poId`، `/projects/:projectId/deliveries` | اعتماد `PO` في `Approvals` + توريدات `expected_delivery_date` اليوم وفروقات الاستلام `discrepancy_status = 'open'` في `My Day` و`Workspace` |
| **المستودعات وسندات الصرف** | `material_issues`, `inventory_approver_positions` | `InventoryPermissions.canApproveIssue` عبر `storage.canUserApproveIssues` + `project_workflow_assignments` (`wh_issue_approve`) | `/projects/:projectId/warehouse` | اعتماد سندات الصرف (`status = 'pending_approval'`) في `Approvals` |
| **الرخص والمعاملات** | `permit_transactions`, `permit_transaction_steps` | `PermitPermissions` + [server/permits-service.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/permits-service.ts) (مع استبعاد نسخ `tasks.sourceType = 'permit_step'` لمنع الازدواج) | `/permits/:id` | خطوات الرخص المسندة والتنبيهات القريبة من الانتهاء في `My Day` و`Workspace` و`Approvals` |
| **تسليم الوحدات** | `unit_handovers` | محصور حصراً بمن يحقق `HandoverPermissions.canAccessSection(user, positions)` | `/handover/:id` | مواعيد المعاينة `inspection_date` والتسليم `handover_date` ونقل العداد في `My Day` و`Workspace` |
| **المنظمات ودعوات المشاريع** | `organization_invitations` | `ProjectInvitationPermissions.canRespond` لمديري المنظمة المدعوة | `/invitations` | قبول/رفض دعوات الانضمام للمشاريع (`pending`) في `Approvals` |
| **الرئيسية وسجل التدقيق الجنائي** | `audit_events`, `audit_entity_links` | [server/audit-service.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/audit-service.ts) + [server/audit-routes.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/audit-routes.ts) | `/` ([my-actions.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/components/home/my-actions.tsx)) و`/audit-log` | زر انتقال من بطاقة `إجراءاتي` في الرئيسية إلى `/my-space` + خط زمني جنائي مدمج داخل درج الفحص السريع |

---

## الهيكل الوظيفي وتجربة المستخدم للإصدار المرحلي الأول

```mermaid
flowchart TD
    Entry["مساحتي (My Space) — /my-space و /tasks"] --> TopBar["الشريط العلوي الموحد: فلتر المشاريع + البحث السريع + زر إنشاء مهمة + عدادات حية"]
    TopBar --> M1["1. يومي (My Day)"]
    TopBar --> M2["2. مساحة العمل (Workspace)"]
    TopBar --> M3["3. الاعتمادات (Approvals)"]

    M1 --> D1["شريط مؤشرات اليوم (6 بطاقات تفاعلية)"]
    M1 --> D2["متأخرات وتجاوزات SLA + مهام حرجة"]
    M1 --> D3["مستحق ومثبّت ليومي + إضافة سريعة ليومي"]
    M1 --> D4["أنشطة الموقع المجدولة اليوم (WIR/MIR + تسليم وحدات + توريدات PO) + اعتمادات اليوم"]

    M2 --> SubTabs["فلاتر السياق: مهامي | بانتظار إجرائي | أنشطة قيد التنفيذ | بانتظار الآخرين | المفوَّضة | المكتملة"]
    SubTabs --> V1["عرض القائمة (List View)"]
    SubTabs --> V2["لوحة كانبان 7 أعمدة (Kanban Board)"]
    SubTabs --> V3["الحاويات التخطيطية (Planner Buckets — 9 افتراضية + مخصصة)"]

    M3 --> A1["قائمة الانتظار المصنفة (يمين/بداية): هندسي | مصفوفة إنجاز | مشتريات | باطن | مالية | مستودع | رخص ودعوات"]
    M3 --> A2["لوحة الفحص والقرار (يسار/نهاية): تفاصيل السجل + فحص SoD + التفويض + التوقيع الرقمي SHA-256"]

    V1 & V2 & V3 & D2 & D3 --> Drawer["درج الفحص والإجراء السريع + الخط الزمني للتدقيق (Quick-Inspect Drawer)"]
```

### تخطيط الواجهة التفصيلي للمحاور الثلاثة

#### أولاً: `☀️ يومي (My Day)`
- **شريط مؤشرات اليوم (`6 بطاقات KPI`)**: `إجمالي مهام اليوم` · `متأخرات / تجاوز SLA` · `اعتمادات بانتظار قراري` · `فحوصات ومواعيد اليوم` · `مهام المسار الحرج (Critical)` · `أُنجز اليوم`.
- **إدخال سريع أعلى الصفحة**: حقل `+ أضف مهمة إلى يومي...` ينشئ مهمة شخصية (`projectId = null`) أو مهمة مشروع ويثبّتها تلقائياً في `My Day` (`pinnedToday = true`).
- **4 أقسام مركّزة قابلة للطي**:
  1. **متأخرات وتجاوزات المهل التعاقدية (`Overdue & SLA Breached`)** — مرتّبة حسب درجة تأثير المسار الحرج (`Critical Path Impact`) وعمر التأخير (بما يوافق عتبات `REQUEST_STALLED_DAYS` في `shared/home.ts` و`DECISION_OVERDUE_DAYS` في `shared/payments.ts`).
  2. **اعتمادات عاجلة اليوم (`Approvals Waiting Today`)** — أهم الاعتمادات المعلّقة مع زر انتقال مباشر لقرار الاعتماد.
  3. **مستحق أو مثبّت ليومي (`Due & Pinned Today`)** — المهام المستحقة اليوم أو التي ثبّتها المستخدم بنجمة `⭐ يومي` من أي قسم، مع **الترحيل الذكي** لمثبّتات الأيام السابقة غير المكتملة بشارة `مُرحّلة` وزر `إلغاء تثبيت المرحّلات القديمة`.
  4. **فحوصات الموقع والتوريدات المجدولة اليوم (`Scheduled Site Activities Today`)** — طلبات `requests` المجدولة بتاريخ اليوم (`request_revisions.scheduled_date`)، مواعيد معاينة وتسليم الوحدات (`unit_handovers.inspection_date` / `handover_date` للمخوّلين)، وتوريدات أوامر الشراء المتوقعة اليوم (`purchase_orders.expected_delivery_date`).

#### ثانياً: `🗂️ مساحة العمل (Workspace)`
- **شريط التصفية الفرعي (`6 عدسات عمل`)**:
  - `مهامي (My Tasks)` · `بانتظار إجرائي (Waiting For Me)` · `أنشطة قيد التنفيذ (In Progress — مع زر استئناف العمل ↗)` · `بانتظار الآخرين (Waiting On Others)` · `المهام المفوَّضة (Delegated)` · `المكتملة (Completed)`.
- **أوضاع العرض الثلاثة (`Polymorphic Views`)**:
  1. **القائمة الكثيفة (`List View`)**: جدول احترافي يدعم التجميع حسب (`المشروع`، `الأولوية`، `القسم / نوع السجل`، `الحالة`)، مع شارات المسار الحرج (`None..Critical`)، عداد الـ SLA المزدوج، نجمة التثبيت في `My Day`، والتعديل السريع.
  2. **لوحة كانبان (`Kanban Board`)**: الأعمدة الـ 7 القياسية (`قائمة الانتظار Backlog`، `لم يبدأ Not Started`، `قيد التنفيذ In Progress`، `بانتظار المراجعة Waiting Review`، `بانتظار الاعتماد Waiting Approval`، `متوقف Blocked`، `مكتمل Completed`) مع حدود `WIP` اختيارية ومسارات أفقية (`Swimlanes` حسب المشروع أو الأولوية أو القسم).
  3. **الحاويات (`Buckets View`)**: 9 حاويات افتراضية (`عاجل`، `هذا الأسبوع`، `الأسبوع القادم`، `أعمال الموقع`، `المكتب الفني`، `التجاري والمستخلصات`، `العقود ومقاولو الباطن`، `المشتريات والمستودع`، `شخصي`) مع زر `+ حاوية جديدة` وسحب البطاقات بينها عبر `work_item_overlays` دون تغيير الحالة الرسمية للسجل في النظام.

#### ثالثاً: `✍️ الاعتمادات (Approvals)`
- **شريط ملخص التعرض المالي والتشغيلي**: إجمالي المعاملات بانتظار الاعتماد، المعاملات المتأخرة (`> 3 أيام` مالية حسب `DECISION_OVERDUE_DAYS` / `> 7 أيام` هندسية)، إجمالي القيمة المالية المعلّقة بالريال (تُحجب تلقائياً لحسابات `Consultant` وغير المخوّلين)، والمعاملات التي أنهاها المراجع المفوَّض وجاهزة للتوقيع النهائي (`✓ تمت المراجعة الفنية`).
- **تصميم اللوحة المقسّمة (`Split-Pane Decision Desk`)**:
  - **القائمة اليمنى (في RTL)**: بطاقات المعاملات مصنّفة بفلاتر سريعة متوافقة مع أقسام `cpmp` (`الكل` · `هندسي WIR/MIR/SD/NCR` · `مصفوفة الإنجاز IPC` · `مشتريات PO` · `مقاولو باطن SC/VO/CB` · `مالية PAY/BR/Fines` · `مستودع Issues` · `رخص ودعوات`).
  - **لوحة القرار اليسرى (في RTL)**: تعرض ملخص السجل الكامل، المرفقات، البنود المالية، شارة التحقق من **فصل المهام (`SoD`)**، وأزرار الحوكمة الأربعة:
    1. **الاعتماد الإلزامي بالتوقيع الرقمي (`Approve / Sign with Mandatory SHA-256 Signature`)** — يشترط وجود توقيع محفوظ في ملف المستخدم (`users.signature` في [shared/schema.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/schema.ts#L198)) مع إتاحة نافذة رفع فورية للتوقيع إن كان مفقوداً، ويولّد بصمة رقمية `SHA-256` تحفظ نوع التفويض (`اعتماد بالتوقيع الرقمي`، `اعتماد بصلاحية مصفوفة المشروع project_workflow_assignments`، أو `اعتماد بالإنابة عن المفوِّض`).
    2. **إعادة للمراجعة / رفض مسبب (`Return / Reject`)** مع إلزامية ذكر السبب.
    3. **تعيين مراجع فني (`Assign Reviewer`)** — متاح لأي معتمد مخوّل لإرسال المعاملة لزميل في نفس المنظمة لإبداء الرأي الفني مع بقاء القرار النهائي والمساءلة (`Accountable`) لدى المعتمد الأصلي.
    4. **تفويض التنفيذ (`Delegate Execution`)** — متاح حصراً لمديري المشاريع ومديري المنظمات/النظام لتفويض زميل مؤهل في نفس المنظمة (مع منع التفويض الفرعي، وفحص عدم تعارض `SoD`، وتسجيل المفوِّض الأصلي في `audit_events.actingOnBehalfOfUserId` المدعوم في [shared/schema.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/schema.ts#L3586) و[server/audit-service.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/audit-service.ts#L30)).

---

## التعديلات التقنية المقترحة (Proposed Changes)

### 1. طبقة البيانات المشتركة والتهجير (`shared/` & Migration)

#### [MODIFY] [shared/schema.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/schema.ts#L67-L80)
تحديث جدول `tasks` (الأسطر 67–80) ومخططات التحقق `insertTaskSchema` / `updateTaskSchema` (الأسطر 1267–1275) بشكل متوافق كلياً مع السجلات الحالية ومزامنة `permit_step`، وإضافة الجداول الأربعة الرشيقة الخاصة بالإصدار الأول فقط:

```typescript
// 1. ترقية جدول tasks لدعم المهام الشخصية الخاصة (projectId nullable) والعزل التام حسب المنظمة (organizationId) والحالات الـ 7
export const tasks = pgTable("tasks", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  projectId: varchar("project_id").references(() => projects.id, { onDelete: "cascade" }), // Nullable للمهام الشخصية!
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }), // عزل تام لمهام المشاريع داخل منظمة المنشئ
  title: text("title").notNull(),
  description: text("description"),
  type: text("type").notNull().default("general"), // يحافظ على general | inspection_request | permission_request | approval_request | permit_step + يضيف personal | project | workflow | approval | review | meeting_action | contract_action | procurement_action | commercial_action
  assignedTo: varchar("assigned_to").references(() => teamMembers.id, { onDelete: "set null" }),
  assigneeUserId: varchar("assignee_user_id").references(() => users.id, { onDelete: "set null" }),
  createdBy: varchar("created_by").references(() => users.id, { onDelete: "set null" }),
  priority: text("priority").notNull().default("medium"), // low | medium | high | urgent
  criticalPathImpact: varchar("critical_path_impact", { length: 16 }).notNull().default("none"), // none | low | medium | high | critical
  status: text("status").notNull().default("not_started"), // backlog | not_started | in_progress | waiting_review | waiting_approval | blocked | completed (يدعم أيضاً todo / in-progress للتوافق مع permits-service.ts)
  visibility: text("visibility").notNull().default("org_project"), // private | org_project
  dueDate: date("due_date"),
  completedAt: timestamp("completed_at"),
  completedBy: varchar("completed_by").references(() => users.id, { onDelete: "set null" }),
  estimatedHours: decimal("estimated_hours", { precision: 6, scale: 2 }),
  progressPercent: integer("progress_percent").notNull().default(0),
  workLocationId: varchar("work_location_id").references(() => workLocations.id, { onDelete: "set null" }),
  discipline: text("discipline"),
  blockedReason: text("blocked_reason"),
  sourceType: text("source_type"), // e.g. permit_step
  sourceId: varchar("source_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// 2. حاويات التنظيم التخطيطية (Planner Buckets — لكل مستخدم)
export const workBuckets = pgTable("work_buckets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  systemKey: varchar("system_key", { length: 40 }), // urgent | this_week | next_week | site | technical | commercial | contracts | procurement | personal | null
  nameAr: text("name_ar").notNull(),
  nameEn: text("name_en").notNull(),
  color: varchar("color", { length: 24 }).notNull().default("blue"),
  sortOrder: integer("sort_order").notNull().default(0),
  archived: boolean("archived").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// 3. طبقة التخصيص الشخصي على أي سجل في النظام دون تكراره (تثبيت في My Day + الحاوية + ملاحظة خاصة)
export const workItemOverlays = pgTable("work_item_overlays", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  entityType: varchar("entity_type", { length: 50 }).notNull(),
  entityId: varchar("entity_id", { length: 128 }).notNull(),
  bucketId: varchar("bucket_id").references(() => workBuckets.id, { onDelete: "set null" }),
  bucketPinned: boolean("bucket_pinned").notNull().default(false),
  pinnedToday: boolean("pinned_today").notNull().default(false),
  pinnedTodayDate: date("pinned_today_date"),
  personalPriority: varchar("personal_priority", { length: 16 }),
  personalNote: text("personal_note"),
  snoozedUntil: timestamp("snoozed_until"),
  sortOrder: integer("sort_order").notNull().default(0),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  userEntityUq: uniqueIndex("work_item_overlays_user_entity_uq").on(t.userId, t.entityType, t.entityId),
}));

// 4. سجل التفويض وتعيين المراجعين (يحفظ المساءلة Accountable لدى المفوِّض)
export const workDelegations = pgTable("work_delegations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  projectId: varchar("project_id").references(() => projects.id, { onDelete: "cascade" }),
  organizationId: varchar("organization_id").references(() => organizations.id, { onDelete: "cascade" }),
  entityType: varchar("entity_type", { length: 50 }).notNull(),
  entityId: varchar("entity_id", { length: 128 }).notNull(),
  entityRef: text("entity_ref"),
  workflowStage: varchar("workflow_stage", { length: 64 }),
  mode: varchar("mode", { length: 24 }).notNull(), // delegate_execution | assign_reviewer
  accountableUserId: varchar("accountable_user_id").notNull().references(() => users.id),
  delegateUserId: varchar("delegate_user_id").notNull().references(() => users.id),
  status: varchar("status", { length: 24 }).notNull().default("active"), // active | review_submitted | completed | recalled
  instructions: text("instructions"),
  responseNote: text("response_note"),
  reviewVerdict: varchar("review_verdict", { length: 24 }), // verified | changes_needed
  dueDate: timestamp("due_date"),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// 5. شارات التوثيق والتوقيع الرقمي للاعتمادات (4 مستويات توثيق مع SHA-256)
export const approvalAttestations = pgTable("approval_attestations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  projectId: varchar("project_id").references(() => projects.id, { onDelete: "cascade" }),
  entityType: varchar("entity_type", { length: 50 }).notNull(),
  entityId: varchar("entity_id", { length: 128 }).notNull(),
  workflowStage: varchar("workflow_stage", { length: 64 }),
  attestationMode: varchar("attestation_mode", { length: 36 }).notNull(), // standard | digital_signature | delegated_matrix_authority | acting_on_behalf_of
  signatoryUserId: varchar("signatory_user_id").notNull().references(() => users.id),
  accountablePrincipalUserId: varchar("accountable_principal_user_id").references(() => users.id),
  delegationId: varchar("delegation_id").references(() => workDelegations.id, { onDelete: "set null" }),
  signatureSnapshotUrl: text("signature_snapshot_url"),
  payloadSha256: varchar("payload_sha256", { length: 64 }).notNull(),
  signedAt: timestamp("signed_at").notNull().defaultNow(),
});
```

#### [NEW] [shared/my-space.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/my-space.ts)
تعريف عقد البيانات الموحد `UnifiedWorkItem`، دوال توحيد الحالات الـ 7 عبر أقسام `cpmp` الـ 11 (بما في ذلك تحويل `todo` ↔ `not_started` و`in-progress` ↔ `in_progress` للتوافق مع `tasks` القديمة و`permits-service.ts`)، حساب درجة المسار الحرج (`criticalPathImpact`)، الحاويات الـ 9 الافتراضية، وقواعد انتقال بطاقات كانبان.

#### [MODIFY] [shared/permissions.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/permissions.ts)
إضافة `MySpacePermissions` للتحقق من:
- خصوصية المهام الشخصية (`type === 'personal' || visibility === 'private'`) لمنشئها (`createdBy === user.id`) حصراً دون استثناء أي دور إداري،
- عزل مهام المشاريع في جدول `tasks` داخل نفس المنظمة فقط (`task.organizationId === userOrgId`) رؤيةً وتعديلاً وإسناداً،
- اشتراط وجود توقيع محفوظ في الملف الشخصي (`Boolean(user.signature?.trim())`) قبل السماح بأي اعتماد من مكتب الاعتمادات،
- إتاحة `assign_reviewer` لأي معتمد مخوّل داخل نفس المنظمة، وحصر `delegate_execution` بمديري المشاريع (`isProjectManagerPosition`) ومديري المنظمات/النظام داخل نفس المنظمة مع **منع التفويض الفرعي** (`!activeDelegationForUser`),
- منع تعارض فصل المهام (`SoD`) في أوامر الدفع (`payment_orders`) ومستخلصات مقاولي الباطن (`payment_subcontractor_certificates`) ومستخلصات مصفوفة الإنجاز (`progress_payment_certificates`) (`preparer/submittedBy !== approver` و`preparer/submittedBy !== delegate`)،
- فحص حجب القيم المالية (`canSeeCommercialValues`) بحيث تُحجب عن قطاع `Consultant` وغير المخوّلين.

#### [NEW] [migrate_my_space_stage1.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/migrate_my_space_stage1.ts) & [MODIFY] [package.json](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/package.json#L12-L20)
- سكربت تهجير آمن وقابل لإعادة التشغيل (`Idempotent`) على نفس نمط [migrate_permits_tables.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/migrate_permits_tables.ts) و[migrate_audit_tables.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/migrate_audit_tables.ts): يفك قيد `NOT NULL` عن `tasks.project_id`، يضيف الأعمدة الجديدة لجدول `tasks` في حال عدم وجودها، وينشئ الجداول الأربعة والفهارس دون المساس بأي بيانات قائمة.
- تسجيل أمر `"db:migrate-my-space": "tsx --env-file=.env migrate_my_space_stage1.ts"` في `package.json`.

---

### 2. محرك التجميع والاعتمادات في الخادم (`server/`)

#### [MODIFY] [server/storage.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/storage.ts#L787-L850) & [MODIFY] [server/routes.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/routes.ts#L1905-L1993)
- تحديث `storage.createTask` و`storage.updateTask` في `server/storage.ts` بحيث يتم التحقق من وجود المشروع (`this.getProject(insertTask.projectId)`) **فقط** عندما يكون `projectId` غير فارغ، مما يسمح بإنشاء المهام الشخصية الخاصة (`projectId: null`).
- تأمين مسارات `/api/tasks` و`/api/tasks/:id` الحالية في `server/routes.ts` بحيث تتطلب تسجيل الدخول (`getCurrentUserWithOrg`)، وتحجب المهام الشخصية الخاصة عن غير منشئها، وتتخطى تسجيل `storage.createActivity` عند غياب `projectId` (لأن `activities.projectId` غير قابل للفراغ)، مع الإبقاء الكامل على استدعاء `permitsService.applyTaskStatus` لخطوات الرخص.

#### [NEW] [server/my-space-service.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/my-space-service.ts)
- يقرأ بالتوازي (`Promise.all`) جميع السجلات المصرح للمستخدم برؤيتها من أقسام `cpmp` الفعلية (بنفس منهجية التجميع الخادمي السريع في [server/home-routes.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/home-routes.ts)):
  1. `tasks` (مهام المستخدم الشخصية + مهام المشاريع المرئية، مع استبعاد `sourceType = 'permit_step'` عند دمج `permit_transaction_steps` مباشرة لمنع التكرار)،
  2. `requests` + `request_revisions` (`WIR`, `MIR`, `MAR`, `SSR`, `DSR`, `SD`, `ASD`, `RFI`, `NCR`, `SI`) عبر [server/request-visibility.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/request-visibility.ts) و[server/step-authorization.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/step-authorization.ts)،
  3. `snag_lists` + `snag_items`،
  4. `progress_payment_certificates` (محكومة بـ `ProgressMatrixPermissions`)،
  5. `subcontractor_contract_boq_items` (`isVariation = true` و`voStatus = 'pending_approval'`)، `payment_subcontractor_certificates`، و`payment_chargebacks` (محكومة بـ `SUBCONTRACTOR_WORKFLOW_STAGES` وحجب `Consultant`)،
  6. `rfqs`، `purchase_orders`، و`deliveries` ذات `discrepancy_status = 'open'`،
  7. `material_issues` (`status = 'pending_approval'` عبر `storage.canUserApproveIssues` و`project_workflow_assignments`)،
  8. `payment_bill_requests`، `payment_orders`، و`payment_fines` (محكومة بـ `PAYMENTS_WORKFLOW_STAGES` و`ACCOUNTANT_TITLES` من [server/payments-routes.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/payments-routes.ts) وحجب `Consultant`)،
  9. `permit_transactions` + `permit_transaction_steps` (محكومة بـ `PermitPermissions` وتنبيهات `permitAttention` من [shared/permits.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/permits.ts))،
  10. `unit_handovers` (فقط عند تحقق `HandoverPermissions.canAccessSection`)،
  11. `organization_invitations` (`status = 'pending'` لمن يحقق `ProjectInvitationPermissions.canRespond`).
- يدمج `project_workflow_assignments` و`work_delegations` لتحديد `ballInCourt` بدقة (`mine_direct`, `mine_delegated`, `mine_pool`, `waiting_on_delegate`, `waiting_on_counterparty`, `active_record`)، ويدمج تخصيصات المستخدم (`work_item_overlays` و`work_buckets`) وشهادات التوقيع (`approval_attestations`).

#### [NEW] [server/my-space-routes.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/my-space-routes.ts)، [MODIFY] [server/routes.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/routes.ts#L600-L615)، و[MODIFY] [server/audit-routes.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/audit-routes.ts#L34)
تسجيل `registerMySpaceRoutes(app, { getCurrentUserWithOrg, handleError })` في `server/routes.ts` (بجوار `registerHomeRoutes` في السطر 608):
- `GET /api/my-space/stage1` — يعيد حمولة موحدة وسريعة تضم بيانات `myDay`، عناصر `workspace`، طابور `approvals`، الحاويات `buckets`، والعدادات الحية (بالإضافة إلى `GET /api/my-space/badge-count` خفيف للقائمة الجانبية).
- `GET /api/my-space/entity-timeline` — يعيد الخط الزمني المصفّى للسجل من `audit_events` و`audit_entity_links` للمستخدم المصرح له برؤية السجل (مع حجب الحقول المالية المختومة `COMMERCIAL_SEALED` عن غير المخوّلين).
- `POST /api/my-space/tasks` & `PATCH /api/my-space/tasks/:id` — إنشاء وتحديث المهام الشخصية ومهام المشاريع وتثبيتها في `My Day`.
- `PATCH /api/my-space/overlays` — تثبيت/إلغاء تثبيت أي سجل في `My Day`، نقله بين الحاويات (`Buckets`)، أو حفظ ملاحظة شخصية.
- `POST /api/my-space/buckets` / `PATCH /api/my-space/buckets/:id` / `DELETE /api/my-space/buckets/:id` — إدارة الحاويات المخصصة.
- `POST /api/my-space/delegations` / `POST /api/my-space/delegations/:id/respond` / `POST /api/my-space/delegations/:id/recall` — تفويض التنفيذ أو تعيين مراجع فني مع تسجيل الحدث الجنائي عبر `recordAuditEvent` في [server/audit-service.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/audit-service.ts) وإرسال إشعار فوري عبر `notificationService` و`notificationWss.sendNotification` في [server/websocket.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/websocket.ts#L109).
- `POST /api/my-space/approvals/decide` — بوابة تنفيذ قرارات الاعتماد/الإعادة مع التحقق من فصل المهام (`SoD`)، وتنفيذ التحديث النظامي للوحدة الأصلية (بما يشمل حركات المخزون أو المستخلصات أو الرخص أو إطلاق `webhookService.emit`)، وحفظ بصمة `SHA-256` في `approval_attestations`، وتمرير `actingOnBehalfOfUserId` لسجل التدقيق عند الاعتماد بالإنابة.
- إضافة تصنيف عمليات `/api/my-space/*` (التفويض، سحب التفويض، التوقيع الرقمي، الاعتماد/الرفض) في `classifyApiMutation` داخل `server/audit-routes.ts`.

---

### 3. الترجمة الثنائية الكاملة (`shared/i18n/`)

#### [NEW] [shared/i18n/ar/myspace.json](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/i18n/ar/myspace.json) & [shared/i18n/en/myspace.json](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/i18n/en/myspace.json)
- إنشاء ملفي ترجمة عربية (`RTL`) وإنجليزية (`LTR`) متطابقي المفاتيح لـ `My Day` و`Workspace` و`Approvals` ودرج الفحص والتفويض.
- تسجيل مساحة الأسماء `myspace` في [shared/i18n/index.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/i18n/index.ts#L50-L53)، وإضافة `"my_space": "مساحتي"` / `"My Space"` في [shared/i18n/ar/nav.json](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/i18n/ar/nav.json) و[shared/i18n/en/nav.json](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/i18n/en/nav.json)، وإضافة تسميات الحالات الـ 7 ومستويات التوثيق إلى [shared/i18n/ar/enums.json](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/i18n/ar/enums.json) و[shared/i18n/en/enums.json](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/shared/i18n/en/enums.json) التزاماً بقاعدة المصدر الموحد للـ Enums في المشروع.

---

### 4. واجهة المستخدم المعيارية (`client/src/`)

#### [MODIFY] [client/src/App.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/App.tsx#L139) & [client/src/components/app-sidebar.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/components/app-sidebar.tsx#L25-L115) & [client/src/components/home/my-actions.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/components/home/my-actions.tsx)
- ربط المسارين `/my-space` و`/tasks` بمكوّن الصفحة الجديد `MySpace` في `App.tsx` (بحيث تظل أي روابط قديمة تشير إلى `/tasks` تعمل بسلاسة).
- وضع **مساحتي (`my_space`)** في المرتبة الثانية مباشرة تحت `الرئيسية` (`home`) في `AppSidebar` وفتحه لكافة المستخدمين (إزالة `"activity"` من شرط `isSuperAdmin` في السطر 111) مع شارة عدد العناصر العاجلة/المعلّقة (`GET /api/my-space/badge-count` مع `meta: { persist: false }` لعدم تجميد العداد في `localStorage`).
- إضافة رابط انتقال سريع من لوحة `إجراءاتي` في الصفحة الرئيسية (`my-actions.tsx`) إلى `/my-space`.

#### [NEW] حزمة مكونات الإصدار الأول (`client/src/pages/MySpace.tsx` & `client/src/components/my-space/`)
- `[NEW]` [client/src/pages/MySpace.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/pages/MySpace.tsx) — الغلاف الرئيسي للإصدار الأول مع مبدّل الأوضاع الثلاثة (`☀️ يومي` | `🗂️ مساحة العمل` | `✍️ الاعتمادات`)، فلتر المشاريع والأولوية والبحث، وحوار إنشاء مهمة جديدة (شخصية أو مرتبطة بمشروع وموقع عمل `workLocations`).
- `[NEW]` [client/src/components/my-space/my-day-tab.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/components/my-space/my-day-tab.tsx) — واجهة **My Day** الكاملة (شريط الـ KPIs، إضافة سريعة ليومي، المتأخرات، الاعتمادات العاجلة، المثبّت ليومي، وأنشطة الموقع والتوريدات المجدولة اليوم).
- `[NEW]` [client/src/components/my-space/workspace-tab.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/components/my-space/workspace-tab.tsx) — واجهة **Workspace** مع الفلاتر الـ 6 ومبدّل العروض (`List` | `Kanban` | `Buckets`).
- `[NEW]` [client/src/components/my-space/workspace-list-view.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/components/my-space/workspace-list-view.tsx) — عرض القائمة الكثيفة القابلة للتجميع مع التثبيت السريع وزر `استئناف العمل ↗` نحو المسار الأصلي للقسم في `cpmp`.
- `[NEW]` [client/src/components/my-space/workspace-kanban-view.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/components/my-space/workspace-kanban-view.tsx) — لوحة كانبان ذات الـ 7 أعمدة والـ Swimlanes والسحب المحكوم ببوابات سير العمل.
- `[NEW]` [client/src/components/my-space/workspace-buckets-view.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/components/my-space/workspace-buckets-view.tsx) — لوحة الحاويات التخطيطية (9 افتراضية + إنشاء وتعديل حاويات مخصصة).
- `[NEW]` [client/src/components/my-space/approvals-tab.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/components/my-space/approvals-tab.tsx) — واجهة **Approvals** المقسّمة (`Split-Pane Decision Desk`) مع فحص `SoD`، عرض التوقيع الرقمي المحفوظ في `users.signature` وبصمة `SHA-256`، والتفويض/تعيين المراجع.
- `[NEW]` [client/src/components/my-space/work-item-drawer.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/components/my-space/work-item-drawer.tsx) — درج المعاينة والإجراء السريع الجانبي (`Sheet` لسطح المكتب من `ui/sheet.tsx` و`Drawer` للجوال من `ui/drawer.tsx`) مع تبويب **الخط الزمني للتدقيق (`Audit Timeline`)** المتصل بـ `GET /api/my-space/entity-timeline` وزر انتقال لسجل التدقيق الكامل `/audit-log` لـ `super_admin`.
- `[NEW]` [client/src/components/my-space/delegation-dialog.tsx](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/client/src/components/my-space/delegation-dialog.tsx) — نافذة التفويض المراقَب (`تفويض بالتنفيذ` أو `تعيين مراجع فني`) محصورة بأعضاء منظمة المستخدم المؤهلين.

---

## خطة التحقق والاختبار (Verification Plan)

### الاختبارات الآلية والتحقق البرمجي
1. **سلامة الأنواع والبناء**:
   - تشغيل `npm run check` للتأكد من خلو `shared/` و`server/` و`client/` من أي أخطاء TypeScript.
   - تشغيل `npm run build` للتحقق من نجاح بناء الواجهة (Vite) والخادم (esbuild).
2. **فحص تطابق الترجمة ودعم RTL/LTR**:
   - تشغيل `npm run i18n:scan` للتأكد من تطابق كافة مفاتيح `ar/myspace.json` و`en/myspace.json` و`nav.json` و`enums.json`.
3. **اختبار التهجير والتكامل الأمني (`scripts/test-my-space-stage1.ts`)**:
   - تشغيل `npm run db:migrate-my-space` (`npx tsx --env-file=.env migrate_my_space_stage1.ts`) والتحقق آلياً من:
     - عدم تكرار خطوات الرخص (`permit_transaction_steps`) مع المهام المنسوخة في `tasks` (`sourceType = 'permit_step'`)، واستمرار عمل `permitsService.applyTaskStatus`،
     - نجاح إنشاء مهمة شخصية بحقل `projectId = null` وعزلها التام بحيث لا يراها أي مستخدم آخر حتى لو كان `org_admin` أو `super_admin`، وعزل مهام المشاريع داخل منظمة المنشئ فقط بحيث لا يراها المقاول أو الاستشاري الخارجي،
     - رفض تنفيذ أي اعتماد عبر `POST /api/my-space/approvals/decide` إذا كان `users.signature` فارغاً، وحظر التفويض بالتنفيذ (`delegate_execution`) عن غير المديرين وحظر التفويض الفرعي،
     - حجب القيم المالية والمدفوعات (`commercial === null`) عن حسابات الاستشاري (`Consultant`)، وحجب سجلات تسليم الوحدات عن غير المخوّلين بـ `HandoverPermissions`،
     - منع اعتماد المستخدم لمستخلص (`SC` / `Progress IPC`) أو أمر دفع (`PAY`) أعدّه بنفسه (`SoD`)،
     - توليد وحفظ بصمة `SHA-256` في `approval_attestations` وتسجيل `actingOnBehalfOfUserId` في `audit_events` عند التفويض.

### التحقق اليدوي في المتصفح
1. تشغيل بيئة التطوير `npm run dev` وفتح `http://localhost:5000/my-space` و`http://localhost:5000/tasks` (المنفذ الافتراضي `PORT=5000` في [server/app.ts](file:///c:/Users/TechSpec/OneDrive%20-%20Fursan%20Al-Nama%20Co.%20Ltd/المستندات/GitHub/cpmp/server/app.ts#L156)) باللغتين **العربية (`RTL`)** و**الإنجليزية (`LTR`)**، واختبار التبديل بين **`☀️ يومي`** و**`🗂️ مساحة العمل`** (القائمة، كانبان، الحاويات) و**`✍️ الاعتمادات`** (الاعتماد بالتوقيع الرقمي، الإعادة، وتعيين مراجع فني)، والتحقق من التجاوب على شاشات الجوال.
