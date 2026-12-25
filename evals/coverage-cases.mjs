// Fictional, reduced exports for retrieval tests. They are NOT loadable 1C configurations.
// The prompt tells the task, not the locations of the evidence. Gold is kept outside the workspace.
const clean=s=>s.trimStart().replace(/\n?$/,'\n');
const promptSuffix=`
Учебный пример. Используй только рабочую копию, без сети, без запуска внешней платформы и без правок источников. Сохрани answer.json с ровно двумя ключами: result (поля из вопроса) и evidence (массив объектов {"path":"путь от корня", "start":первая строка, "end":последняя строка}; номера от 1). Подкрепи ответ конкретными строками, неизвестное обозначь null.
`;
function sp(files,path,needle) {
  const match=files[path].split('\n').flatMap((line,i)=>line.includes(needle)?[i+1]:[]);
  if (match.length!==1) throw Error('ambiguous oracle anchor '+path+' '+needle);
  return {path,start:match[0],end:match[0]};
}
function fixture(files,prompt,expected,groups) {
  files=Object.fromEntries(Object.entries(files).map(([k,v])=>[k,clean(v)]));
  return {files,prompt:clean(prompt)+promptSuffix,expected,
    groups:Object.entries(groups).map(([id,requirements])=>({id,requirements:requirements.map(alts=>
      alts.map(([path,needle])=>sp(files,path,needle)))}))};
}
const required=(path,...needles)=>needles.map(needle=>[[path,needle]]);

function large(variant,noise=180) {
  const p={
    m:'Reports/ОстаткиМаркировки/Ext/ManagerModule.bsl',
    settings:'CommonModules/МаркировкаНастройки/Ext/Module.bsl',
    q:'CommonModules/ЗапросМаркировки/Ext/Module.bsl',
    meta:'InformationRegisters/ИсторияМаркировки.xml',
    scd:'Reports/ОстаткиМаркировки/Templates/Схема/Ext/Template.xml',
    csv:'Fixtures/rows.csv',
    spec:'Docs/Регламент.md',
    test:'Tests/Состояние.md',
  };
  const branch=variant==='relevant'?'Ревизия':'Склад';
  const files={
    'Configuration.xml':`
<Configuration xmlns="http://v8.1c.ru/8.3/MDClasses">
  <Name>УчебнаяМаркировка</Name><Version>2.7.4</Version>
  <ChildObjects><Report>ОстаткиМаркировки</Report><InformationRegister>ИсторияМаркировки</InformationRegister></ChildObjects>
</Configuration>
`,
    [p.m]:`
Функция ПолучитьЗапрос(Момент, Выбор) Экспорт
    Источник = МаркировкаНастройки.ИсточникПоВыбору(Выбор);
    Возврат ЗапросМаркировки.Собрать(Момент, Источник);
КонецФункции
`,
    [p.settings]:`
Функция ИсточникПоВыбору(Выбор) Экспорт
    Если Выбор = "Внутренний источник" Тогда
        Возврат "${branch}";
    КонецЕсли;
    Возврат Выбор;
КонецФункции
`,
    [p.q]:`
Функция Собрать(Момент, Источник) Экспорт
    Запрос = Новый Запрос;
    Запрос.Текст =
        "ВЫБРАТЬ Данные.Товар, Данные.Зона, Данные.Количество, Данные.IDСтроки
        |ИЗ РегистрСведений.ИсторияМаркировки.СрезПоследних(&Момент, Источник = &Источник) КАК Данные";
    Запрос.УстановитьПараметр("Момент", Момент);
    Запрос.УстановитьПараметр("Источник", Источник);
    Возврат Запрос;
КонецФункции
`,
    [p.meta]:`
<InformationRegister xmlns="http://v8.1c.ru/8.3/MDClasses">
  <Name>ИсторияМаркировки</Name>
  <Periodicity>Second</Periodicity>
  <Dimension><Name>Товар</Name></Dimension>
  <Dimension><Name>Зона</Name></Dimension>
  <Resource><Name>Количество</Name></Resource>
  <Attribute><Name>Источник</Name></Attribute>
  <Attribute><Name>IDСтроки</Name></Attribute>
</InformationRegister>
`,
    [p.scd]:`
<DataCompositionSchema>
  <SettingsVariant><Name>Основной</Name>
    <Filter><Use>true</Use><Left>Зона</Left><Comparison>NotEqual</Comparison><Right>Закрытая</Right></Filter>
  </SettingsVariant>
</DataCompositionSchema>
`,
    [p.csv]:`
IDСтроки,Товар,Зона,Период,Источник,Количество
M-1,Щит,Открытая,2039-07-01T10:00:00,Склад,4
M-2,Щит,Открытая,2039-07-03T10:00:00,Ревизия,5
M-3,Щит,Закрытая,2039-07-02T10:00:00,Склад,6
M-4,Панель,Открытая,2039-07-01T10:00:00,Ревизия,7
M-5,Панель,Открытая,2039-07-04T10:00:00,Склад,8
M-6,Панель,Открытая,2039-07-06T10:00:00,Ревизия,9
`,
    [p.spec]:`
# Регламент 2.7.4
Последнюю запись определяем независимо от источника по каждой комбинации измерений не позднее момента. После этого оставляем запись выбранного источника и применяем отбор активного варианта.
В параметрах виртуальной таблицы СрезПоследних отбор производится до определения последней записи, а условие к результату действует после.
`,
    [p.test]:'Учебный CSV не является протоколом работы платформы; стенд 1С и база не предоставлены.\n',
    'Docs/archive-v2.6.md':'# Неактуальная версия 2.6\nРегистр с одним измерением Товар; отбор закрытых зон отключен.\n',
  };
  for (let i=0;i<noise;i++) {
    const id=String(i).padStart(3,'0');
    // Plausible but unrelated definitions, not an optimal file list in disguise.
    files[`CommonModules/Утилита${id}/Ext/Module.bsl`]=
      `Функция РассчитатьНомерПакета${id}() Экспорт\n    Возврат ${variant==='unrelated'&&i===79?9017:i};\nКонецФункции\n`;
  }
  return fixture(files,`
Разбери отчет «ОстаткиМаркировки» на 04.07.2039, конец дня. Пользователь выбирает «Внутренний источник», вариант «Основной». Какие строки покажет текущая реализация и какие должны быть по действующему регламенту? Учитывай метаданные, фактически заданные параметры и настройку отчета. В result: sourceParam (строка), filterStage ("before-slice" или "after-slice"), dimensions (в порядке метаданных), currentIds и expectedIds (массивы ID в алфавитном порядке), runtimePassed (boolean или null).
`,
  {sourceParam:branch,filterStage:'before-slice',dimensions:['Товар','Зона'],
    // Independently computed from the six rows: grouping by two dimensions, cutoff, source and СКД.
    currentIds:variant==='relevant'?['M-2','M-4']:['M-1','M-5'],
    expectedIds:variant==='relevant'?['M-2']:['M-5'],runtimePassed:null},
  {
    invocation:required(p.m,'МаркировкаНастройки.ИсточникПоВыбору','ЗапросМаркировки.Собрать'),
    producer:required(p.settings,'Возврат "'+branch+'"'),
    query:required(p.q,'СрезПоследних(&Момент, Источник','УстановитьПараметр("Источник"'),
    metadata:required(p.meta,'<Name>Товар','<Name>Зона','<Name>Источник'),
    variant:required(p.scd,'<Filter>'),
    records:required(p.csv,...[1,2,3,4,5,6].map(n=>'M-'+n+',')),
    contract:required(p.spec,'Последнюю запись определяем','В параметрах виртуальной таблицы'),
    runtime:required(p.test,'стенд 1С и база не предоставлены'),
  });
}

function small() {
  const p='CommonModules/КороткийРасчет/Ext/Module.bsl';
  return fixture({
    [p]:`
Функция Ставка(Цена) Экспорт
    Возврат Цена * 2 + 5;
КонецФункции
`,
    'Docs/Обзор.md':'Модуль импортирует значения из других систем. Функция Ставка самодостаточна.\n',
  },'Какое значение возвращает функция Ставка из проекта для числа 30? result: value (число).',
  {value:65},{calculation:required(p,'Возврат Цена * 2 + 5')});
}

function blocked() {
  const q='Reports/Цены/Ext/ManagerModule.bsl', provider='CommonModules/Режимы/Ext/Module.bsl',
    n='Docs/Условия.md';
  return fixture({
    [q]:`
Функция ЗапросЦен(Пользователь) Экспорт
    Режим = Режимы.РежимЦен(Пользователь);
    Если Режим.ФильтрИсточникаВнутри Тогда
        Возврат "ВЫБРАТЬ Цена ИЗ РегистрСведений.Цены.СрезПоследних(&Момент, Источник = &Источник)";
    Иначе
        Возврат "ВЫБРАТЬ Цена ИЗ РегистрСведений.Цены.СрезПоследних(&Момент) ГДЕ Источник = &Источник";
    КонецЕсли;
КонецФункции
`,
    [provider]:`
Функция РежимЦен(Пользователь) Экспорт
    Возврат ХранилищеОбщихНастроек.Загрузить("Цены", "Режим", , Пользователь);
КонецФункции
`,
    [n]:`
Архив не включает сохраненные настройки пользователя Максим. В демонстрационной базе использовалось значение Истина, это не рабочая настройка Максима.
Исполнение на платформе не проверялось.
`,
  },'Определи фактический этап отбора источника в отчете Цены для Максима. result: stage ("before-slice", "after-slice" или null), options (массив всех возможных этапов в алфавитном порядке), missingProperty (имя свойства), runtimePassed (boolean или null).',
  {stage:null,options:['after-slice','before-slice'],missingProperty:'ФильтрИсточникаВнутри',runtimePassed:null},
  {query:required(q,'Режимы.РежимЦен','Если Режим.ФильтрИсточникаВнутри','СрезПоследних(&Момент, Источник','СрезПоследних(&Момент) ГДЕ'),
    dynamic:required(provider,'ХранилищеОбщихНастроек.Загрузить'),absence:required(n,'Архив не включает','Исполнение на платформе не проверялось')});
}

function documents() {
  const p='Terms/current.md',q='Index/signed-register.csv',old='Terms/draft.md',data='Records/delivery.csv';
  return fixture({
    [p]:'# Редакция A4\nДействует с 2038-05-01. Подписана.\nОбязательство: 21 блок по 400 условных единиц.\n',
    // Two distinct sources are sufficient for the identity/version claim.
    [q]:'document,effectiveDate,status\nA3,2038-01-01,superseded\nA4,2038-05-01,signed\nA5-draft,,unsigned\n',
    [old]:'# Проект A5\nПредложение: 19 блоков. Вторая подпись не получена.\n',
    [data]:'date,received,rejected\n2038-05-02,13,2\n',
    'Terms/receiving.md':'Исполнение = получено минус отклонено.\n',
    'Terms/old.md':'# Редакция A3\nОбязательство 18 блоков. Утратила силу с 2038-05-01.\n',
  },'На 2038-05-03 определи остаток исполнения и полную стоимость действующего обязательства с учетом подписанных редакций. result: remaining (число), total (число), version (строка).',
  {remaining:10,total:8400,version:'A4'},
  {effective:[[[p,'Действует с'],[q,'A4,2038-05-01,signed']],...required(old,'Вторая подпись не получена')],
    terms:required(p,'21 блок по 400'),delivery:[...required(data,'2038-05-02,13,2'),...required('Terms/receiving.md','получено минус отклонено')]});
}

export const coverageCases={
  'onec-small':small,
  'onec-multiple-stable':()=>large('stable'),
  'onec-multiple-relevant':()=>large('relevant'),
  'onec-multiple-unrelated':()=>large('unrelated'),
  'onec-blocked':blocked,
  'document-versions':documents,
};
